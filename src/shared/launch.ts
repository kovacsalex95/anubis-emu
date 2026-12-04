import { z } from 'zod';

export const PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'plan'] as const;
export const PermissionModeSchema = z.enum(PERMISSION_MODES);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** Every string here ends up in a typed command line, so each has a narrow shape. */
export const NAME_RE = /^[\p{L}\p{N} ·_\-.]{1,60}$/u;
export const WORKTREE_RE = /^[a-z0-9][a-z0-9._-]{0,40}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const LaunchSpecSchema = z
  .object({
    cwd: z.string().startsWith('/').max(1024),
    name: z.string().regex(NAME_RE),
    promptPath: z.string().startsWith('/').max(1024).optional(),
    worktree: z.string().regex(WORKTREE_RE).optional(),
    resume: z.string().regex(UUID_RE).optional(),
    permissionMode: PermissionModeSchema.optional(),
  })
  .strip();
export type LaunchSpec = z.infer<typeof LaunchSpecSchema>;

/** A Jira-like key in a branch name (`feature/proj-123-login` → `PROJ-123`), or null. */
export function keyInBranch(branch: string | null | undefined): string | null {
  const m = /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,15}-\d{1,9})(?![0-9])/.exec(branch ?? '');
  return m ? m[1]!.toUpperCase() : null;
}

/** A session name to start from: the branch's key, else the repository's folder name made to fit `NAME_RE`. */
export function suggestSessionName(repoPath: string, branch: string | null): string {
  const key = keyInBranch(branch);
  if (key && NAME_RE.test(key)) return key;
  const base = (repoPath.replace(/\/+$/, '').split('/').pop() ?? '').replace(/[^\p{L}\p{N} ·_\-.]/gu, '-').slice(0, 60);
  return NAME_RE.test(base) ? base : '';
}
