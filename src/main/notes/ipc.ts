import { app, dialog, shell } from 'electron';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { IdSchema } from '../../shared/ids';
import { MAX_NOTE_BYTES, NoteFileSchema, type NoteResult } from '../../shared/notes';
import type { PersistedState } from '../../shared/state';
import type { OpenNotes } from '../../shared/notesApi';
import type { Services } from '../app/services';
import type { Handle } from '../ipc/core';
import { IpcRefused } from '../ipc';
import { log, errText } from '../log';
import { closeOpenNote, pruneOpenNotes, renameOpenNote, setOpenNote } from '../stateMerge';
import { NotesStore, type Trash } from './store';

const openNotes = (s: PersistedState): OpenNotes => Object.fromEntries(s.workspaces.map((w) => [w.id, w.openNote]));

/**
 * Tests only, honoured by an unpackaged build alone (like `ANUBIS_FAKE_JIRA`): `ANUBIS_FAKE_TRASH=<dir>` moves
 * deleted notes into that folder instead of the OS trash, and `ANUBIS_FAKE_SAVE_PATH=<file>` answers Export's save
 * dialog with that file, so no e2e run touches the user's trash or opens a dialog it cannot click.
 */
function testStubs(): { trash?: Trash; savePath?: string } {
  if (app.isPackaged) return {};
  const out: { trash?: Trash; savePath?: string } = {};
  const dir = process.env.ANUBIS_FAKE_TRASH;
  if (dir) {
    out.trash = (p) => {
      mkdirSync(dir, { recursive: true });
      renameSync(p, join(dir, `${Date.now()}-${basename(p)}`));
      return Promise.resolve();
    };
  }
  if (process.env.ANUBIS_FAKE_SAVE_PATH) out.savePath = process.env.ANUBIS_FAKE_SAVE_PATH;
  return out;
}

/**
 * The note calls (decisions.md "Notes"): every one zod-checked through `makeHandle`, every workspace id one main
 * knows. Main keeps each workspace's `openNote` in step (a rename follows it; a move, a delete or a missing file
 * clears it) and answers with every workspace's open note, which the page mirrors. Returns the store, so a deleted
 * workspace's notes can follow it to the trash.
 */
export function registerNotesIpc(handle: Handle, s: Pick<Services, 'store' | 'page' | 'host'>): NotesStore {
  const stubs = testStubs();
  const notes = new NotesStore(join(app.getPath('userData'), 'notes'), stubs.trash ?? ((p) => shell.trashItem(p)));
  const { store } = s;
  // A note deleted or renamed outside the app while it was closed: the workspace shows its tab again.
  store.update((st) => pruneOpenNotes(st, (ws, f) => notes.exists(ws, f)));

  const known = (id: string) => {
    if (!store.get().workspaces.some((w) => w.id === id)) throw new IpcRefused('state');
  };
  /** A failed file operation becomes a reason the page shows, never an unhandled error. */
  const guard = async <T extends object>(what: string, fn: () => NoteResult<T> | Promise<NoteResult<T>>): Promise<NoteResult<T>> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof IpcRefused) throw err;
      log('warn', `note ${what} failed`, { err: errText(err) });
      return { ok: false, error: `Could not ${what} the note: ${err instanceof Error ? err.message : String(err)}` };
    }
  };
  const withOpen = <T extends object>(r: NoteResult<T>) => (r.ok ? { ...r, openNotes: openNotes(store.get()) } : r);

  handle('notes:list', [IdSchema], (ws) => {
    known(ws);
    const list = notes.list(ws);
    const open = store.get().workspaces.find((w) => w.id === ws)?.openNote;
    if (open && !list.some((n) => n.name === open)) store.update((st) => closeOpenNote(st, ws, open));
    return { notes: list, openNotes: openNotes(store.get()) };
  });
  handle('notes:read', [IdSchema, NoteFileSchema], (ws, name) => {
    known(ws);
    return guard('read', () => notes.read(ws, name));
  });
  handle('notes:write', [IdSchema, NoteFileSchema, z.string().max(MAX_NOTE_BYTES + 1)], (ws, name, text) => {
    known(ws);
    return guard('save', () => notes.write(ws, name, text));
  });
  handle('notes:create', [IdSchema], (ws) => {
    known(ws);
    return guard('create', () => {
      const r = notes.create(ws);
      if (r.ok) store.update((st) => setOpenNote(st, ws, r.name) ?? st);
      return withOpen(r);
    });
  });
  handle('notes:rename', [IdSchema, NoteFileSchema, z.string().max(200)], (ws, from, to) => {
    known(ws);
    return guard('rename', () => {
      const r = notes.rename(ws, from, to);
      if (r.ok) store.update((st) => renameOpenNote(st, ws, from, r.name));
      return withOpen(r);
    });
  });
  for (const kind of ['move', 'copy'] as const) {
    handle(`notes:${kind}`, [IdSchema, NoteFileSchema, IdSchema], (from, name, to) => {
      known(from);
      known(to);
      return guard(kind, () => {
        const r = notes.transfer(kind, from, name, to);
        if (r.ok && kind === 'move') store.update((st) => closeOpenNote(st, from, name));
        return withOpen(r);
      });
    });
  }
  handle('notes:delete', [IdSchema, NoteFileSchema], (ws, name) => {
    known(ws);
    return guard('delete', async () => {
      const r = await notes.delete(ws, name);
      if (r.ok) store.update((st) => closeOpenNote(st, ws, name));
      return withOpen(r);
    });
  });
  handle('notes:setOpen', [IdSchema, NoteFileSchema.nullable()], (ws, name) => {
    known(ws);
    if (name && !notes.exists(ws, name)) return { ok: false as const, error: 'This note is gone.', openNotes: openNotes(store.get()) };
    store.update((st) => setOpenNote(st, ws, name) ?? st);
    return { ok: true as const, openNotes: openNotes(store.get()) };
  });
  // Export: a copy wherever the person picks. The app never reads, edits or tracks that file; the note stays.
  handle('notes:export', [IdSchema, NoteFileSchema], (ws, name) => {
    known(ws);
    return guard<{ path: string | null }>('export', async () => {
      if (!notes.exists(ws, name)) return { ok: false, error: 'This note is gone.' };
      let target = stubs.savePath ?? null;
      if (!target) {
        const win = s.page.window;
        if (!win) return { ok: true, path: null };
        // It starts in the workspace's first folder (a shell path, mapped for this machine: on Windows
        // `\\wsl.localhost\…`), else home.
        const first = store.get().workspaces.find((w) => w.id === ws)?.items.dirs[0];
        const startDir = s.host.toHostPath(first ?? s.host.home);
        const res = await dialog.showSaveDialog(win, {
          title: 'Export note',
          defaultPath: existsSync(startDir) ? join(startDir, name) : name,
          filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'All files', extensions: ['*'] }],
          properties: ['createDirectory', 'showOverwriteConfirmation', 'dontAddToRecent'],
        });
        if (res.canceled || !res.filePath) return { ok: true, path: null };
        target = res.filePath;
      }
      const r = notes.exportTo(ws, name, target);
      return r.ok ? { ok: true, path: target } : r;
    });
  });
  return notes;
}
