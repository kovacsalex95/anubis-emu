import { posix } from 'node:path';
import { hfs } from '../host/fs';
import { LaunchSpecSchema, type LaunchSpec } from '../../shared/launch';
import { CONTROL_RE } from './quote';
import { rootOf } from '../roots';

export type Validated = { ok: true; spec: LaunchSpec } | { ok: false; error: string };

/** Linux refuses a single argument over 128 KiB (MAX_ARG_STRLEN); keep a margin. */
export const MAX_PROMPT_BYTES = 120 * 1024;


/**
 * Cwd is an existing directory under one of the work folders; promptPath an existing, readable, regular
 * file; the rest match their patterns. Paths are resolved (symlinks too) before the checks.
 * Errors are short and never echo the input.
 */
export function validateSpec(raw: unknown, roots: readonly string[]): Validated {
  const parsed = LaunchSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { ok: false, error: `invalid ${typeof field === 'string' ? field : 'launch'}` };
  }
  const spec = { ...parsed.data };
  if (CONTROL_RE.test(spec.cwd)) return { ok: false, error: 'the directory name has control characters' };
  if (roots.length === 0) return { ok: false, error: 'no work folder is set (Settings → General)' };
  const cwd = hfs.real(spec.cwd);
  if (!cwd || !hfs.isDir(cwd)) return { ok: false, error: 'the directory does not exist' };
  if (!rootOf(cwd, roots)) return { ok: false, error: 'the directory is not under a work folder' };
  if (CONTROL_RE.test(cwd)) return { ok: false, error: 'the directory name has control characters' };
  spec.cwd = cwd;

  if (spec.promptPath !== undefined) {
    if (!posix.isAbsolute(spec.promptPath) || CONTROL_RE.test(spec.promptPath)) {
      return { ok: false, error: 'the prompt path is not a plain absolute path' };
    }
    const p = hfs.real(spec.promptPath);
    if (!p || CONTROL_RE.test(p)) return { ok: false, error: 'the prompt file does not exist' };
    const st = hfs.stat(p);
    if (!st?.isFile()) return { ok: false, error: 'the prompt path is not a regular file' };
    if (!hfs.readable(p)) return { ok: false, error: 'the prompt file is not readable' };
    if (st.size === 0) return { ok: false, error: 'the prompt file is empty' };
    if (st.size > MAX_PROMPT_BYTES) return { ok: false, error: 'the prompt file is too large for a command-line argument' };
    spec.promptPath = p;
  }
  if (spec.resume && (spec.promptPath || spec.worktree)) {
    return { ok: false, error: 'a resume takes no prompt file or worktree' };
  }
  return { ok: true, spec };
}
