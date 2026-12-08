import { copyFileSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IdSchema } from '../../shared/ids';
import { clashes, freeName, MAX_NOTE_BYTES, nextScratchName, noteFileName, NoteFileSchema, sortNotes, type NoteInfo, type NoteResult } from '../../shared/notes';
import { atomicWrite } from '../store';

/** Moves a file or folder to the OS trash (`shell.trashItem`; the e2e tests stub it). */
export type Trash = (path: string) => Promise<void>;

const TOO_BIG = `A note is at most ${MAX_NOTE_BYTES / 1024 / 1024} MB.`;
const GONE = 'This note is gone.';

/**
 * The notes on disk: `<root>/<workspace id>/<name>.md` (decisions.md "Notes"). The folders are the source of truth:
 * nothing about notes is kept in state.json except which one a workspace shows. Every name and id is checked again
 * here, whatever the caller checked, so no call can name a path outside a workspace's folder. Notes live on the
 * app's side of the machine on every platform (not where the shells run), so no Host is involved.
 */
export class NotesStore {
  constructor(
    private readonly root: string,
    private readonly trash: Trash,
  ) {}

  /** The workspace's folder (which may not exist yet). */
  dir(workspaceId: string): string {
    if (!IdSchema.safeParse(workspaceId).success) throw new Error('bad workspace id');
    return join(this.root, workspaceId);
  }

  private file(workspaceId: string, name: string): string {
    if (!NoteFileSchema.safeParse(name).success) throw new Error('bad note name');
    return join(this.dir(workspaceId), name);
  }

  /** The workspace's notes' file names (only names the app could have made), as a person reads them. */
  names(workspaceId: string): string[] {
    let entries: string[];
    try {
      entries = readdirSync(this.dir(workspaceId));
    } catch {
      return [];
    }
    return sortNotes(entries.filter((n) => NoteFileSchema.safeParse(n).success && this.isFile(join(this.dir(workspaceId), n))));
  }

  private isFile(p: string): boolean {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  }

  exists(workspaceId: string, name: string): boolean {
    return NoteFileSchema.safeParse(name).success && this.isFile(this.file(workspaceId, name));
  }

  list(workspaceId: string): NoteInfo[] {
    return this.names(workspaceId).flatMap((name) => {
      try {
        const st = statSync(this.file(workspaceId, name));
        return [{ name, size: st.size, mtime: st.mtimeMs }];
      } catch {
        return [];
      }
    });
  }

  read(workspaceId: string, name: string): NoteResult<{ text: string }> {
    const p = this.file(workspaceId, name);
    if (!this.isFile(p)) return { ok: false, error: GONE };
    if (statSync(p).size > MAX_NOTE_BYTES) return { ok: false, error: TOO_BIG };
    return { ok: true, text: readFileSync(p, 'utf8') };
  }

  /** Atomic (temp file, then rename). Only an existing note is written, so a late autosave never brings one back. */
  write(workspaceId: string, name: string, text: string): NoteResult<object> {
    if (Buffer.byteLength(text, 'utf8') > MAX_NOTE_BYTES) return { ok: false, error: TOO_BIG };
    const p = this.file(workspaceId, name);
    if (!this.isFile(p)) return { ok: false, error: GONE };
    atomicWrite(p, text);
    return { ok: true };
  }

  /** A new, empty `scratch-<n>.md` (the lowest free n). */
  create(workspaceId: string): NoteResult<{ name: string }> {
    const dir = this.dir(workspaceId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = nextScratchName(this.names(workspaceId));
    writeFileSync(join(dir, name), '', { flag: 'wx', mode: 0o600 });
    return { ok: true, name };
  }

  /** `to` is what the person typed (`.md` is added). A clash with another note of the workspace is refused. */
  rename(workspaceId: string, from: string, to: string): NoteResult<{ name: string }> {
    const src = this.file(workspaceId, from);
    if (!this.isFile(src)) return { ok: false, error: GONE };
    const n = noteFileName(to);
    if (!n.ok) return n;
    if (n.file === from) return { ok: true, name: from };
    if (clashes(n.file, this.names(workspaceId).filter((f) => f !== from))) return { ok: false, error: `A note named “${n.file}” already exists here.` };
    renameSync(src, this.file(workspaceId, n.file));
    return { ok: true, name: n.file };
  }

  /** Copies or moves a note into another workspace, as `<name>-2.md` and so on when the name is taken there. */
  transfer(kind: 'copy' | 'move', from: string, name: string, to: string): NoteResult<{ name: string }> {
    const src = this.file(from, name);
    if (!this.isFile(src)) return { ok: false, error: GONE };
    if (from === to) return { ok: false, error: 'That is the note’s own workspace.' };
    mkdirSync(this.dir(to), { recursive: true, mode: 0o700 });
    const target = freeName(name, this.names(to));
    const dst = this.file(to, target);
    if (kind === 'copy') copyFileSync(src, dst, constants.COPYFILE_EXCL);
    else renameSync(src, dst);
    return { ok: true, name: target };
  }

  /** To the OS trash, so it can be undone there. */
  async delete(workspaceId: string, name: string): Promise<NoteResult<object>> {
    const p = this.file(workspaceId, name);
    if (!this.isFile(p)) return { ok: false, error: GONE };
    await this.trash(p);
    return { ok: true };
  }

  /** A deleted workspace's notes go to the trash too (its whole folder, when it has one). */
  async deleteWorkspace(workspaceId: string): Promise<void> {
    const dir = this.dir(workspaceId);
    if (existsSync(dir)) await this.trash(dir);
  }

  /** Writes a copy of the note to `target` (a path the person picked); the note stays and is not linked to it. */
  exportTo(workspaceId: string, name: string, target: string): NoteResult<object> {
    const src = this.file(workspaceId, name);
    if (!this.isFile(src)) return { ok: false, error: GONE };
    copyFileSync(src, target);
    return { ok: true };
  }
}
