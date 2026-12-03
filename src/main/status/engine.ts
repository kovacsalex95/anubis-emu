import { NAME_RE } from '../../shared/launch';
import type { Win } from '../../shared/state';
import type { StatusMap, WinStatus } from '../../shared/status';
import { log } from '../log';
import { processTable } from '../proc';
import type { PtyManager } from '../pty';
import type { Store } from '../store';
import { readAgents, type Agent } from './agents';
import { computeStatus } from './compute';
import { EventsTailer } from './events';

type Deps = {
  store: Store;
  ptys: PtyManager;
  claudePath: string | null;
  pushStatuses: (m: StatusMap) => void;
  pushWindows: (wins: Win[]) => void;
  /** A window entered needs-you. */
  onNeedsYou: (win: Win) => void;
  /** Poll interval while any window has a Claude session, and while none has. */
  agentsActiveMs?: number;
  agentsIdleMs?: number;
  tickMs?: number;
  readAgentsFn?: (claudePath: string) => Promise<Agent[] | null>;
};

/**
 * Polls `claude agents --json` (every 2 s while a window has a Claude session, else 5 s), tails META's events file every second, scans
 * /proc, and derives one status per window. It also keeps each window's session id following the
 * live one (after `/clear`, or a resume that forks).
 */
export class StatusEngine {
  private agents: Agent[] | null = null;
  private readonly typedAt = new Map<string, number>();
  private statuses: StatusMap = {};
  private timers: NodeJS.Timeout[] = [];
  private polling = false;
  private lastPoll = 0;
  readonly events: EventsTailer;

  constructor(private readonly deps: Deps) {
    this.events = new EventsTailer(() => deps.store.get().settings.metaRoot);
  }

  start(): void {
    void this.pollAgents();
    this.timers.push(
      setInterval(() => {
        this.events.poll();
        this.recompute();
        const active = Object.values(this.statuses).some((s) => s.status !== 'shell' && s.status !== 'exited');
        const every = active ? (this.deps.agentsActiveMs ?? 2000) : (this.deps.agentsIdleMs ?? 5000);
        if (Date.now() - this.lastPoll >= every) void this.pollAgents();
      }, this.deps.tickMs ?? 1000),
    );
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  /** The launcher typed a line: show `starting` for up to 5 s. */
  markTyped(winId: string): void {
    this.typedAt.set(winId, Date.now());
    this.recompute();
  }

  current(): StatusMap {
    return this.statuses;
  }

  async pollAgents(): Promise<void> {
    if (this.polling) return;
    if (!this.deps.claudePath) {
      this.agents = null;
      return;
    }
    this.polling = true;
    this.lastPoll = Date.now();
    try {
      const read = this.deps.readAgentsFn ?? readAgents;
      this.agents = await read(this.deps.claudePath);
    } finally {
      this.polling = false;
    }
    this.recompute();
  }

  recompute(): void {
    const { store, ptys } = this.deps;
    const table = processTable();
    const now = Date.now();
    const next: StatusMap = {};
    const follow: { winId: string; agent: Agent; talked: boolean }[] = [];
    const eventsOn = this.events.available;
    for (const win of store.get().windows) {
      const res = computeStatus({
        win,
        shellPid: ptys.pid(win.id),
        table,
        agents: this.agents,
        lastEvent: (sid) => this.events.last.get(sid),
        typedAt: this.typedAt.get(win.id),
        now,
      });
      if (res.agent) {
        const talked = res.status === 'busy' || this.events.stopped.has(res.agent.sessionId);
        follow.push({ winId: win.id, agent: res.agent, talked });
      }
      const prev = this.statuses[win.id];
      next[win.id] = {
        status: res.status,
        since: prev && prev.status === res.status ? prev.since : now,
        ...(eventsOn ? {} : { needsYouOff: true }),
      };
      if (res.status === 'needs-you' && prev?.status !== 'needs-you') this.deps.onNeedsYou(win);
    }
    this.followSessions(follow);
    if (JSON.stringify(next) !== JSON.stringify(this.statuses)) {
      this.statuses = next;
      this.deps.pushStatuses(next);
    }
  }

  /**
   * The window's sessionId follows the live one; a window whose shell started claude by hand adopts it.
   * `talked` records that the session had a turn; a followed new session id starts without one.
   */
  private followSessions(follow: { winId: string; agent: Agent; talked: boolean }[]): void {
    const { store } = this.deps;
    const changed: string[] = [];
    const wins = store.get().windows;
    const updates = new Map<string, Win>();
    for (const { winId, agent, talked } of follow) {
      const win = wins.find((w) => w.id === winId);
      if (!win) continue;
      const same = win.claude?.sessionId === agent.sessionId;
      if (win.claude && same && win.claude.seen && (win.claude.talked || !talked)) continue;
      let claude = win.claude;
      if (claude) {
        if (!same) log('info', 'session id followed', { winId });
        const { talked: _t, ...rest } = claude;
        claude = { ...rest, sessionId: agent.sessionId, seen: true, ...((same && claude.talked) || talked ? { talked: true } : {}) };
      } else {
        const name = [agent.name, win.title].find((n): n is string => !!n && NAME_RE.test(n));
        if (!name) continue;
        claude = { sessionId: agent.sessionId, name, lastLaunch: { cwd: win.cwd, name }, startedAt: new Date().toISOString(), seen: true, ...(talked ? { talked: true } : {}) };
      }
      updates.set(winId, { ...win, kind: 'claude', claude });
      changed.push(winId);
    }
    if (changed.length === 0) return;
    const next = store.update((s) => ({ ...s, windows: s.windows.map((w) => updates.get(w.id) ?? w) }));
    this.deps.pushWindows(next.windows.filter((w) => changed.includes(w.id)));
  }

  statusOf(winId: string): WinStatus | undefined {
    return this.statuses[winId]?.status;
  }
}
