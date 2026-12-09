import { create } from 'zustand';
import { NOTE_MODES, type NoteInfo, type NoteMode } from '../../shared/notes';
import type { OpenNotes } from '../../shared/notesApi';
import { useAnubis } from './store';
import { useUi } from './ui';

/**
 * The page's side of notes (decisions.md "Notes"): each workspace's list, as main last listed it, and a short
 * message ("Exported to …", or why a call was refused). Main owns the files and `openNote`; every change goes
 * through `window.anubis.notes`, and its answer is mirrored here.
 */
type NotesState = {
  lists: Record<string, NoteInfo[]>;
  /** A short message under the list; `error` marks a refusal. */
  flash: { text: string; error: boolean } | null;
  /** The note whose name is being edited in the list (F2, double-click, Rename). */
  renaming: { workspaceId: string; name: string } | null;
};

export const useNotes = create<NotesState>(() => ({ lists: {}, flash: null, renaming: null }));

let flashTimer: ReturnType<typeof setTimeout> | null = null;
export function flash(text: string, error = false): void {
  if (flashTimer) clearTimeout(flashTimer);
  useNotes.setState({ flash: { text, error } });
  flashTimer = setTimeout(() => useNotes.setState({ flash: null }), error ? 8000 : 4000);
}

/**
 * The open note's editor registers how to save what is typed but not yet saved: a rename, move, delete or export
 * runs it first, so the call acts on what the person sees.
 */
let flushEditor: (() => Promise<void>) | null = null;
export function setEditorFlush(fn: (() => Promise<void>) | null): void {
  flushEditor = fn;
}
async function flushPending(): Promise<void> {
  try {
    await flushEditor?.();
  } catch {
    // the save says why on its own
  }
}

const mirror = (openNotes: OpenNotes) => useAnubis.getState().applyOpenNotes(openNotes);

/** Lists the workspace's notes again (and mirrors main's open notes: a missing file is no longer open). */
export async function refreshNotes(workspaceId: string): Promise<void> {
  try {
    const r = await window.anubis.notes.list(workspaceId);
    useNotes.setState((s) => ({ lists: { ...s.lists, [workspaceId]: r.notes } }));
    mirror(r.openNotes);
  } catch (err) {
    console.error('notes list refused', err);
  }
}

/** Runs a note call: on success mirrors the open notes and lists the touched workspaces again, else says why. */
async function run<T extends { ok: true; openNotes: OpenNotes }>(p: Promise<T | { ok: false; error: string }>, refresh: string[]): Promise<T | null> {
  let r: T | { ok: false; error: string };
  try {
    r = await p;
  } catch (err) {
    console.error('note call refused', err);
    flash('That did not work.', true);
    return null;
  }
  if (!r.ok) {
    flash(r.error, true);
    return null;
  }
  mirror(r.openNotes);
  await Promise.all(refresh.map(refreshNotes));
  return r;
}

/** + Scratch: a new `scratch-<n>.md`, shown at once in place of the tab. */
export async function newScratch(workspaceId: string): Promise<string | null> {
  const r = await run(window.anubis.notes.create(workspaceId), [workspaceId]);
  if (r) useAnubis.getState().showContent('note');
  return r?.name ?? null;
}

/** Shows the note in place of the workspace's tab (the shells keep running behind it). */
export async function openNote(workspaceId: string, name: string): Promise<void> {
  if (await run(window.anubis.notes.setOpen(workspaceId, name), [workspaceId])) useAnubis.getState().showContent('note');
}

export async function renameNote(workspaceId: string, from: string, to: string): Promise<boolean> {
  await flushPending();
  const r = await run(window.anubis.notes.rename(workspaceId, from, to), [workspaceId]);
  if (r && r.name !== from) moveMode(workspaceId, from, workspaceId, r.name);
  return !!r;
}

export async function transferNote(kind: 'move' | 'copy', from: string, name: string, to: string): Promise<void> {
  await flushPending();
  const r = await run(window.anubis.notes[kind](from, name, to), [from, to]);
  if (!r) return;
  const title = useAnubis.getState().workspaces.find((w) => w.id === to)?.title ?? '';
  if (kind === 'move') moveMode(from, name, to, r.name);
  flash(`${kind === 'move' ? 'Moved' : 'Copied'} to “${title}” as ${r.name}.`);
}

/** Delete asks first; the note goes to the OS trash. */
export function deleteNoteAsked(workspaceId: string, name: string): void {
  useUi.getState().ask({
    title: `Delete “${name}”?`,
    body: ['It goes to the trash, where it can be restored.'],
    actions: [
      {
        label: 'Delete note',
        danger: true,
        run: () => void flushPending().then(() => run(window.anubis.notes.delete(workspaceId, name), [workspaceId])).then((r) => r && forgetMode(workspaceId, name)),
      },
    ],
  });
}

/** Export…: a copy written where the person picks; the note stays where it is. */
export async function exportNote(workspaceId: string, name: string): Promise<void> {
  await flushPending();
  try {
    const r = await window.anubis.notes.export(workspaceId, name);
    if (!r.ok) flash(r.error, true);
    else if (r.path) flash(`Exported to ${r.path}`);
  } catch (err) {
    console.error('note export refused', err);
    flash('The note could not be exported.', true);
  }
}

/**
 * How each note is shown (Editor, Split, Preview) is the page's own preference, per note, kept in this browser's
 * storage; a new note opens in the editor. Losing it costs nothing, so a failing storage is ignored.
 */
const modeKey = (workspaceId: string, name: string) => `anubis.noteMode:${workspaceId}/${name}`;
export function noteMode(workspaceId: string, name: string): NoteMode {
  try {
    const v = localStorage.getItem(modeKey(workspaceId, name));
    return (NOTE_MODES as readonly string[]).includes(v ?? '') ? (v as NoteMode) : 'editor';
  } catch {
    return 'editor';
  }
}
export function setNoteMode(workspaceId: string, name: string, mode: NoteMode): void {
  try {
    if (mode === 'editor') localStorage.removeItem(modeKey(workspaceId, name));
    else localStorage.setItem(modeKey(workspaceId, name), mode);
  } catch {
    // a preference only
  }
}
function moveMode(fromWs: string, from: string, toWs: string, to: string): void {
  const m = noteMode(fromWs, from);
  forgetMode(fromWs, from);
  setNoteMode(toWs, to, m);
}
function forgetMode(workspaceId: string, name: string): void {
  setNoteMode(workspaceId, name, 'editor');
}

/** How many notes a workspace has (main's list): deleting the workspace says so. */
export async function noteCount(workspaceId: string): Promise<number> {
  try {
    return (await window.anubis.notes.list(workspaceId)).notes.length;
  } catch {
    return 0;
  }
}
