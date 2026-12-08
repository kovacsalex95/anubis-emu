import { copyFileSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IdSchema } from '../../shared/ids';
import { clashes, freeName, MAX_NOTE_BYTES, nextScratchName, noteFileName, NoteFileSchema, sortNotes, type NoteInfo, type NoteResult } from '../../shared/notes';
import { atomicWrite } from '../store';

/** Moves a file or folder to the OS trash (`shell.trashItem`; the e2e tests stub it). */
export type Trash = (path: string) => Promise<void>;

const TOO_BIG = `A note is at most ${MAX_NOTE_BYTES / 1024 / 1024} MB.`;
const GONE = 'This note is gone.';

/**
 * The codes a file system answers with when it will not take a name: Windows refuses its device names (`CON`, `NUL`,
 * `COM1`… with any extension) with ERROR_INVALID_NAME, ERROR_ACCESS_DENIED or ERROR_INVALID_PARAMETER, which libuv
 * turns into `ENOENT`, `EPERM` and `EINVAL`. Linux and macOS take those names.
 */
const NAME_CODES = new Set(['EINVAL', 'EPERM', 'ENOENT', 'ENAMETOOLONG', 'EILSEQ']);

/** A file-system error's code (`EINVAL`, `EPERM`…), or a stand-in when it has none. */
function errCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'unknown error';
}

/**
 * What the page shows when the OS refuses a note's new name (decisions.md "Notes"). The OS is the judge: there is no
 * list of reserved names up front, since the same name is fine on Linux and macOS. The code stays in the message for
 * support; the path does not (it is the person's own folder, and says nothing they need).
 */
export function refusedMessage(what: 'create' | 'rename' | 'copy' | 'move', err: unknown): string {
  const code = errCode(err);
  if (code === 'EEXIST') return `A note with this name already exists here (${code}).`;
  if (NAME_CODES.has(code)) return `This name can’t be used on this system (${code}).`;
  return `Could not ${what} the note: the system refused (${code}).`;
}

/** Removes what a failed call may have left: a file it made, a folder it made (only while empty). Never throws. */
function quietly(fn: () => void): void {
  try {
    fn();
  } catch {
    // not there, or not ours to remove
  }
}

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
    const name = nextScratchName(this.names(workspaceId));
    const p = join(dir, name);
    return this.attempt('create', dir, p, null, () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(p, '', { flag: 'wx', mode: 0o600 });
      return { ok: true, name };
    });
  }

  /**
   * Runs a call that makes `dst` (a new note, a renamed, copied or moved one). When the file system refuses, it
   * answers with a reason (`refusedMessage`, or "gone" when `src` vanished meanwhile) and leaves nothing half-done: a
   * file it made at `dst` is removed (never one that was there: `wx` and `COPYFILE_EXCL` fail with `EEXIST` before
   * making anything), and so is `dir` when this call made it and it is still empty. `src` is untouched, since a rename
   * either happens or not.
   */
  private attempt<T extends object>(what: 'create' | 'rename' | 'copy' | 'move', dir: string, dst: string, src: string | null, fn: () => NoteResult<T>): NoteResult<T> {
    const hadDir = existsSync(dir);
    const hadDst = existsSync(dst);
    try {
      return fn();
    } catch (err) {
      if (!hadDst && errCode(err) !== 'EEXIST' && dst !== src) quietly(() => unlinkSync(dst));
      if (!hadDir) quietly(() => rmdirSync(dir));
      if (src && !this.isFile(src)) return { ok: false, error: GONE };
      return { ok: false, error: refusedMessage(what, err) };
    }
  }

  /** `to` is what the person typed (`.md` is added). A clash with another note of the workspace is refused. */
  rename(workspaceId: string, from: string, to: string): NoteResult<{ name: string }> {
    const src = this.file(workspaceId, from);
    if (!this.isFile(src)) return { ok: false, error: GONE };
    const n = noteFileName(to);
    if (!n.ok) return n;
    if (n.file === from) return { ok: true, name: from };
    if (clashes(n.file, this.names(workspaceId).filter((f) => f !== from))) return { ok: false, error: `A note named “${n.file}” already exists here.` };
    const dst = this.file(workspaceId, n.file);
    return this.attempt('rename', this.dir(workspaceId), dst, src, () => {
      renameSync(src, dst);
      return { ok: true, name: n.file };
    });
  }

  /** Copies or moves a note into another workspace, as `<name>-2.md` and so on when the name is taken there. */
  transfer(kind: 'copy' | 'move', from: string, name: string, to: string): NoteResult<{ name: string }> {
    const src = this.file(from, name);
    if (!this.isFile(src)) return { ok: false, error: GONE };
    if (from === to) return { ok: false, error: 'That is the note’s own workspace.' };
    const target = freeName(name, this.names(to));
    const dst = this.file(to, target);
    return this.attempt(kind, this.dir(to), dst, src, () => {
      mkdirSync(this.dir(to), { recursive: true, mode: 0o700 });
      if (kind === 'copy') copyFileSync(src, dst, constants.COPYFILE_EXCL);
      else renameSync(src, dst);
      return { ok: true, name: target };
    });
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
