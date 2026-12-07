import type { Win } from '../../shared/state';
import type { WinStatus } from '../../shared/status';
import { hasAncestor, descendantsNamed, type ProcStat } from '../proc';
import type { Agent } from './agents';
import type { HookEvent } from './events';

export const NEEDS_YOU_TYPES = new Set(['permission_prompt', 'idle_prompt']);
export const STARTING_MS = 5000;

/** decisions.md "Needs-you rule": the newest event is a permission/idle notification and the session is not busy. */
export function needsYou(last: HookEvent | undefined, agentStatus: string | undefined): boolean {
  if (!last || agentStatus === 'busy') return false;
  return last.event === 'Notification' && NEEDS_YOU_TYPES.has(last.notification_type ?? '');
}

export type StatusInput = {
  win: Win;
  shellPid: number | undefined;
  table: Map<number, ProcStat>;
  /** null: `claude agents --json` failed or did not parse. */
  agents: Agent[] | null;
  lastEvent: (sessionId: string) => HookEvent | undefined;
  typedAt: number | undefined;
  now: number;
};

export type StatusResult = { status: WinStatus; agent?: Agent };

/** One status per window, from /proc ancestry, `claude agents --json` and hook events. */
export function computeStatus(i: StatusInput): StatusResult {
  if (i.shellPid === undefined) return { status: i.win.claude?.seen ? 'exited' : 'shell' };
  const agent = i.agents?.find((a) => i.table.has(a.pid) && hasAncestor(a.pid, i.shellPid!, i.table));
  if (agent) {
    // `waiting`: agents' own status while a permission prompt is open (seen with Claude Code 2.1.335).
    if (agent.status === 'waiting' || needsYou(i.lastEvent(agent.sessionId), agent.status)) {
      return { status: 'needs-you', agent };
    }
    if (agent.status === 'busy' || agent.status === 'idle') return { status: agent.status, agent };
    return { status: 'unknown', agent };
  }
  const claudeHere = descendantsNamed(i.shellPid, 'claude', i.table).length > 0;
  if (claudeHere) {
    // A claude process under this shell that agents does not list (yet), or agents failed.
    if (i.agents === null) return { status: 'unknown' };
    return { status: 'starting' };
  }
  if (i.typedAt !== undefined && i.now - i.typedAt < STARTING_MS) return { status: 'starting' };
  if (i.win.claude?.seen) return { status: 'exited' };
  return { status: 'shell' };
}

/**
 * Whether a program, not the shell, holds the shell's terminal: its foreground process group (`tpgid`) is another
 * group. False when the table does not say (macOS without `tpgid`, a shell not seen yet).
 */
export function programInForeground(shellPid: number | undefined, table: ReadonlyMap<number, ProcStat>): boolean {
  if (shellPid === undefined) return false;
  const st = table.get(shellPid);
  const fg = st?.tpgid;
  if (st === undefined || fg === undefined || fg <= 0) return false;
  return fg !== (st.pgid !== undefined && st.pgid > 0 ? st.pgid : shellPid);
}
