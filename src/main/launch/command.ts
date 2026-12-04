import { UUID_RE, WORKTREE_RE, NAME_RE, type LaunchSpec } from '../../shared/launch';
import { quoteFor, type ShellFamily } from './quote';

/**
 * The line typed into the shell. Built only from validated parts; never contains the
 * prompt's text, only `"$(cat '<path>')"`, so the shell reads the file itself.
 * `permissionMode: 'default'` adds no flag: Claude Code's own default (its CLI has no "default" choice).
 */
export function buildCommand(spec: LaunchSpec, sessionId: string, family: ShellFamily = 'posix'): string {
  if (!NAME_RE.test(spec.name)) throw new Error('bad name');
  const q = (s: string) => quoteFor(family, s);
  const parts = ['claude'];
  if (spec.resume) {
    if (!UUID_RE.test(spec.resume)) throw new Error('bad resume id');
    parts.push('--resume', spec.resume);
  } else {
    if (!UUID_RE.test(sessionId)) throw new Error('bad session id');
    parts.push('--session-id', sessionId);
  }
  parts.push('-n', q(spec.name));
  if (spec.permissionMode && spec.permissionMode !== 'default') {
    parts.push('--permission-mode', spec.permissionMode);
  }
  if (spec.worktree && !spec.resume) {
    if (!WORKTREE_RE.test(spec.worktree)) throw new Error('bad worktree');
    parts.push('-w', spec.worktree);
  }
  if (spec.promptPath && !spec.resume) {
    parts.push(`"$(cat ${q(spec.promptPath)})"`);
  }
  return parts.join(' ');
}
