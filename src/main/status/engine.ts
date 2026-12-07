import { NAME_RE } from '../../shared/launch';
import type { Win } from '../../shared/state';
import type { StatusMap, WinStatus } from '../../shared/status';
import { log } from '../log';
import { host } from '../host';
import { descendantsNamed, type ProcessSource, type ProcTable } from '../proc';
import type { PtyManager } from '../pty';
import type { Store } from '../store';
import { readAgents, type Agent } from './agents';
import { computeStatus, programInForeground, STARTING_MS } from './compute';
import { eventsDirOf, EventsTailer } from './events';

type Deps = {
  store: Store;
  /** `ids` (open shells): when given, no process query runs while none is open. */
  ptys: Pick<PtyManager, 'pid'> & Partial<Pick<PtyManager, 'ids'>>;
  claudePath: string | null;
  pushStatuses: (m: StatusMap) => void;
  pushWindows: (wins: Win[]) => void;
  /** A window entered needs-you. */
  onNeedsYou: (win: Win) => void;
  /** A window went from busy to idle: its turn finished. */
  onFinished?: (win: Win) => void;
  /** Where the process tree comes from (the Host's; Linux /proc by default). */
  procs?: ProcessSource;
  /** `claude agents --json` cadence: while a claude runs (or is starting), and while shells are open without one. */
  agentsActiveMs?: number;
  agentsIdleMs?: number;
  tickMs?: number;
  /** The events log folder (tests); default: the Host's, see `eventsDirOf`. */
  eventsDir?: string;
  readAgentsFn?: (claudePath: string) => Promise<Agent[] | null>;
  now?: () => number;
};

/** Statuses that mean a claude runs (or is about to) in the window: agents is polled often then. */
const LIVE: ReadonlySet<WinStatus> = new Set(['starting', 'busy', 'idle', 'needs-you', 'unknown']);

/**
 * Derives one status per window from the shells' process trees, `claude agents --json` and the app's events log, and
 * keeps each window's session id following the live one (after `/clear`, or a resume that forks).
 *
 * One tick per second: tail the events file, read the shells' process subtrees, recompute. `claude agents --json`
 * (a full CLI start) runs every 2 s only while some window has a claude (or is starting one), every 30 s while shells
 * are open without one (so a hand-started claude is adopted), and never with no shell open. All of it is async.
 */
export class StatusEngine {
  private agents: Agent[] | null = null;
  private readonly typedAt = new Map<string, number>();
  private statuses: StatusMap = {};
  private table: ProcTable = new Map();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private polling = false;
  private lastPoll = 0;
  private readonly procs: ProcessSource;
  readonly events: EventsTailer;

  constructor(private readonly deps: Deps) {
    const dir = deps.eventsDir ?? eventsDirOf(host().appDirs().state);
    this.events = new EventsTailer(() => dir);
    this.procs = deps.procs ?? host().processes;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The launcher typed a line: show `starting` for up to 5 s (and poll agents at the fast pace meanwhile). */
  markTyped(winId: string): void {
    this.typedAt.set(winId, this.now());
    this.recompute();
  }

  current(): StatusMap {
    return this.statuses;
  }

  statusOf(winId: string): WinStatus | undefined {
    return this.statuses[winId]?.status;
  }

  /** One step: events, process tree, statuses; then agents when it is due. Never two at once. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.events.poll();
      await this.refreshTable();
      this.recompute();
      if (this.agentsDue()) void this.pollAgents(false);
    } catch (err) {
      log('warn', 'status tick failed', { err: String(err).slice(0, 200) });
    } finally {
      this.ticking = false;
    }
  }

  private shellPids(): number[] {
    const out: number[] = [];
    for (const w of this.deps.store.get().windows) {
      const pid = this.deps.ptys.pid(w.id);
      if (pid !== undefined) out.push(pid);
    }
    return out;
  }

  /** Open shells (on Windows their Linux pids are known only after a snapshot, so this counts windows). */
  private openShells(): number {
    return this.deps.ptys.ids?.().length ?? this.shellPids().length;
  }

  private async refreshTable(): Promise<void> {
    this.table = this.openShells() === 0 ? new Map() : await this.procs.snapshot(this.shellPids());
  }

  /** Whether `claude agents --json` should run now (see the class comment). */
  agentsDue(): boolean {
    if (!this.deps.claudePath) return false;
    if (this.openShells() === 0) return false;
    const shells = this.shellPids();
    const now = this.now();
    const live =
      shells.some((pid) => descendantsNamed(pid, 'claude', this.table).length > 0) ||
      Object.values(this.statuses).some((s) => LIVE.has(s.status)) ||
      [...this.typedAt.values()].some((t) => now - t < STARTING_MS);
    const every = live ? (this.deps.agentsActiveMs ?? 2000) : (this.deps.agentsIdleMs ?? 30_000);
    return now - this.lastPoll >= every;
  }

  /** Reads `claude agents --json` and recomputes. `refresh`: read the process tree first (callers outside a tick). */
  async pollAgents(refresh = true): Promise<void> {
    if (this.polling) return;
    if (!this.deps.claudePath) {
      this.agents = null;
      return;
    }
    this.polling = true;
    this.lastPoll = this.now();
    try {
      const read = this.deps.readAgentsFn ?? readAgents;
      this.agents = await read(this.deps.claudePath);
      if (refresh) await this.refreshTable();
    } finally {
      this.polling = false;
    }
    this.recompute();
  }

  recompute(): void {
    const { store, ptys } = this.deps;
    const now = this.now();
    const next: StatusMap = {};
    const follow: { winId: string; agent: Agent; talked: boolean }[] = [];
    const eventsOn = this.events.available;
    for (const win of store.get().windows) {
      const res = computeStatus({
        win,
        shellPid: ptys.pid(win.id),
        table: this.table,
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
      const atRest = res.status === 'shell' || res.status === 'exited';
      next[win.id] = {
        status: res.status,
        since: prev && prev.status === res.status ? prev.since : now,
        ...(eventsOn ? {} : { needsYouOff: true }),
        ...(atRest && programInForeground(ptys.pid(win.id), this.table) ? { foreground: true as const } : {}),
      };
      if (res.status === 'needs-you' && prev?.status !== 'needs-you') this.deps.onNeedsYou(win);
      if (res.status === 'idle' && prev?.status === 'busy') this.deps.onFinished?.(win);
    }
    this.followSessions(follow);
    if (JSON.stringify(next) !== JSON.stringify(this.statuses)) {
      this.statuses = next;
      this.deps.pushStatuses(next);
    }
  }

  /**
   * The window's sessionId follows the live one; a window whose shell started claude by hand adopts it.
   * `talked` records that the session had a turn (decisions.md "Resume needs a turn"); a followed new session id
   * starts without one.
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
}
