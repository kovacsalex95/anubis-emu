import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { LaunchSpecSchema, type LaunchSpec } from '../../shared/launch';
import { CONTROL_RE } from './quote';

export type Validated = { ok: true; spec: LaunchSpec } | { ok: false; error: string };

/** Linux refuses a single argument over 128 KiB (MAX_ARG_STRLEN); keep a margin. */
export const MAX_PROMPT_BYTES = 120 * 1024;

function real(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

function within(child: string, root: string): boolean {
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Cwd is an existing directory under devRoot; promptPath an existing, readable, regular
 * file; the rest match their patterns. Paths are resolved (symlinks too) before the checks.
 * Errors are short and never echo the input.
 */
export function validateSpec(raw: unknown, devRoot: string): Validated {
  const parsed = LaunchSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { ok: false, error: `invalid ${typeof field === 'string' ? field : 'launch'}` };
  }
  const spec = { ...parsed.data };
  if (CONTROL_RE.test(spec.cwd)) return { ok: false, error: 'the directory name has control characters' };
  const root = real(devRoot);
  const cwd = real(spec.cwd);
  if (!root) return { ok: false, error: 'the dev root does not exist' };
  if (!cwd || !statSync(cwd).isDirectory()) return { ok: false, error: 'the directory does not exist' };
  if (!within(cwd, root)) return { ok: false, error: 'the directory is not under the dev root' };
  if (CONTROL_RE.test(cwd)) return { ok: false, error: 'the directory name has control characters' };
  spec.cwd = cwd;

  if (spec.promptPath !== undefined) {
    if (!isAbsolute(spec.promptPath) || CONTROL_RE.test(spec.promptPath)) {
      return { ok: false, error: 'the prompt path is not a plain absolute path' };
    }
    const p = real(spec.promptPath);
    if (!p || CONTROL_RE.test(p)) return { ok: false, error: 'the prompt file does not exist' };
    const st = statSync(p);
    if (!st.isFile()) return { ok: false, error: 'the prompt path is not a regular file' };
    try {
      accessSync(p, constants.R_OK);
    } catch {
      return { ok: false, error: 'the prompt file is not readable' };
    }
    if (st.size === 0) return { ok: false, error: 'the prompt file is empty' };
    if (st.size > MAX_PROMPT_BYTES) return { ok: false, error: 'the prompt file is too large for a command-line argument' };
    spec.promptPath = p;
  }
  if (spec.resume && (spec.promptPath || spec.worktree)) {
    return { ok: false, error: 'a resume takes no prompt file or worktree' };
  }
  return { ok: true, spec };
}
