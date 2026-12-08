import { z } from 'zod';

/**
 * Notes: plain Markdown files per workspace, in the app's own data folder (decisions.md "Notes"). The folder is the
 * source of truth, so these rules are all that stands between a name the page sends and a path main opens.
 */

/** A note's name without `.md`: one path segment, a safe set of characters, starting with a letter or digit. */
const BASE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;
export const MAX_NOTE_BASE = 80;
/** The cap on one note's size (a write over it is refused, a read too). */
export const MAX_NOTE_BYTES = 5 * 1024 * 1024;

function baseProblem(base: string): string | null {
  if (base.length === 0) return 'Give the note a name.';
  if (base.length > MAX_NOTE_BASE) return `Keep the name to ${MAX_NOTE_BASE} characters.`;
  if (base.includes('..')) return 'A name cannot contain "..".';
  if (!BASE_RE.test(base)) return 'Use letters, digits, spaces, dots, dashes and underscores, starting with a letter or digit.';
  if (/[ .]$/.test(base)) return 'A name cannot end with a space or a dot.';
  return null;
}

/** A stored note's file name (`<base>.md`), as every IPC call checks it. */
export const NoteFileSchema = z
  .string()
  .max(MAX_NOTE_BASE + 3)
  .refine((f) => f.endsWith('.md') && baseProblem(f.slice(0, -3)) === null);

export type NameResult = { ok: true; file: string } | { ok: false; error: string };

/** The file name for what the person typed: trimmed, `.md` added (or kept), checked. */
export function noteFileName(input: string): NameResult {
  const base = input.trim().replace(/\.md$/i, '');
  const problem = baseProblem(base);
  return problem ? { ok: false, error: problem } : { ok: true, file: `${base}.md` };
}

/** Case is ignored when comparing names: macOS and Windows file systems ignore it too. */
const fold = (f: string) => f.toLowerCase();

/** Whether `file` clashes with one of `existing` (case ignored). */
export function clashes(file: string, existing: readonly string[]): boolean {
  const f = fold(file);
  return existing.some((e) => fold(e) === f);
}

/** `scratch-<n>.md` with the lowest free `n` (from 1). */
export function nextScratchName(existing: readonly string[]): string {
  for (let n = 1; ; n++) {
    const f = `scratch-${n}.md`;
    if (!clashes(f, existing)) return f;
  }
}

/**
 * `file` itself when it is free in `existing`, else `<base>-2.md`, `<base>-3.md` and so on (a copy or a move into a
 * workspace that has the name). The base is shortened when the suffix would make it too long.
 */
export function freeName(file: string, existing: readonly string[]): string {
  if (!clashes(file, existing)) return file;
  const base = file.slice(0, -3);
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const f = `${base.slice(0, MAX_NOTE_BASE - suffix.length).replace(/[ .]+$/, '')}${suffix}.md`;
    if (!clashes(f, existing)) return f;
  }
}

/** Sorts note names as a person reads them (`scratch-2` before `scratch-10`). */
export function sortNotes(files: readonly string[]): string[] {
  return [...files].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
}

/** How a note is shown: the editor, the editor beside its preview, or the preview. */
export const NOTE_MODES = ['editor', 'split', 'preview'] as const;
export type NoteMode = (typeof NOTE_MODES)[number];

/** What a note call answers: the result, or a reason the page shows. */
export type NoteResult<T> = ({ ok: true } & T) | { ok: false; error: string };

export type NoteInfo = { name: string; size: number; mtime: number };
