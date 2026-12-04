import { NAME_RE, type LaunchSpec } from './launch';
import type { Win } from './state';
import type { WinStatusInfo } from './status';

/**
 * A Claude window whose session ran here once and whose claude process is gone (after a
 * restart: `exited`) offers Resume. Its shell must be alive: the line is typed into it. The session must
 * have had a turn: an empty one has no conversation to resume (decisions.md "Resume needs a turn").
 */
export function canResume(win: Win | undefined, info: WinStatusInfo | undefined, shellExited: boolean): boolean {
  if (!win || win.kind !== 'claude' || !win.claude?.seen || !win.claude.talked || shellExited) return false;
  return info?.status === 'exited' || info?.status === 'shell';
}

/**
 * `claude --resume <sessionId> -n <name>`: the window's current name (a rename applies here),
 * the last launch's permission mode; never the prompt or the worktree (buildCommand drops them).
 */
export function resumeSpec(win: Win): LaunchSpec | null {
  const c = win.claude;
  if (!c) return null;
  const name = NAME_RE.test(win.title) ? win.title : c.name;
  return {
    cwd: win.cwd,
    name,
    resume: c.sessionId,
    ...(c.lastLaunch.permissionMode ? { permissionMode: c.lastLaunch.permissionMode } : {}),
  };
}
