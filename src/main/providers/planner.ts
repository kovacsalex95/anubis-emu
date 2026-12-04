import { hfs } from '../host/fs';
import type { WinStatus } from '../../shared/status';
import { log } from '../log';
import type { PtyManager } from '../pty';
import type { Store } from '../store';

const CTRL_U = '\x15';
const ENTER_DELAY_MS = 300;
/** A queued line waits at most this long. */
export const QUEUE_TTL_MS = 10 * 60_000;
/** With `autoSubmit`, a typed line counts as taken once the session leaves idle, or after this. */
export const SUBMIT_GRACE_MS = 20_000;
/** At most this many lines wait per planner. */
export const MAX_QUEUE = 20;

export type PlannerTarget = { providerId: string; name: string; sessionName: string; cwd: string; autoSubmit: boolean };

type Deps = {
  store: Store;
  ptys: PtyManager;
  statusOf: (winId: string) => WinStatus | undefined;
  /** The active provider's planner, or null (no provider, paused, or no planner in its manifest). */
  target: () => PlannerTarget | null;
  /** Shows the planner window in the page. */
  reveal?: (winId: string) => void;
  /** Pushes the queue length (status bar "Planner: 1 queued"). */
  onQueue?: (n: number) => void;
  now?: () => number;
};

const real = (p: string) => hfs.real(p);

const LIVE: ReadonlySet<WinStatus> = new Set(['busy', 'idle', 'needs-you', 'starting', 'unknown']);

/**
 * The planner session's queue. A line is typed only into an idle session whose Claude name is the
 * provider's `planner.sessionName` and whose folder is the planner folder; then Enter when `autoSubmit` is on. One
 * line at a time: the next waits until the session has taken the previous one (left idle).
 */
export class PlannerQueue {
  private queue: { line: string; until: number; providerId: string }[] = [];
  /** The last line typed: waiting for its session to leave idle. */
  private awaiting: { winId: string; since: number; submitted: boolean } | null = null;
  /** The page was asked to open a planner window: don't ask again until then. */
  private openingUntil = 0;

  constructor(private readonly deps: Deps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  get length(): number {
    return this.queue.length;
  }

  /** The planner's window: live, named, in the planner folder. */
  findWindow(t: PlannerTarget): string | null {
    const cwd = real(t.cwd);
    if (!cwd) return null;
    const w = this.deps.store
      .get()
      .windows.find((x) => x.claude?.name === t.sessionName && real(x.cwd) === cwd && this.deps.ptys.has(x.id) && LIVE.has(this.deps.statusOf(x.id) ?? 'exited'));
    return w?.id ?? null;
  }

  /**
   * Queues `line` (already checked against the provider's patterns). `open`: no planner window, the page must open
   * one (main launches it with `launchPlanner`); `typed`: typed now; `queued`: waits for the session.
   */
  enqueue(line: string): { planner: 'typed' | 'queued' | 'open'; winId?: string } | { error: string } {
    const t = this.deps.target();
    if (!t) return { error: 'no planner (the provider has none, or it is paused)' };
    if (this.queue.length >= MAX_QUEUE) return { error: 'the planner queue is full' };
    this.queue.push({ line, until: this.now() + QUEUE_TTL_MS, providerId: t.providerId });
    const winId = this.findWindow(t);
    const typed = this.drain();
    this.deps.onQueue?.(this.queue.length);
    if (typed) return { planner: 'typed', winId: typed };
    if (winId) return { planner: 'queued', winId };
    if (this.now() < this.openingUntil) return { planner: 'queued' };
    this.openingUntil = this.now() + QUEUE_TTL_MS;
    return { planner: 'open' };
  }

  /** The page opened the planner window and main typed its launch line. */
  opened(): void {
    this.openingUntil = this.now() + QUEUE_TTL_MS;
  }

  clear(): void {
    this.queue = [];
    this.awaiting = null;
    this.openingUntil = 0;
    this.deps.onQueue?.(0);
  }

  /** On every status change: types the next line when the planner is idle. Returns the window typed into. */
  onStatuses(): string | null {
    if (this.queue.length === 0 && !this.awaiting) return null;
    const before = this.queue.length;
    const typed = this.drain();
    if (this.queue.length !== before) this.deps.onQueue?.(this.queue.length);
    if (typed) this.deps.reveal?.(typed);
    return typed;
  }

  private drain(): string | null {
    const now = this.now();
    const t = this.deps.target();
    const expired = this.queue.filter((q) => q.until < now || q.providerId !== t?.providerId);
    if (expired.length) {
      this.queue = this.queue.filter((q) => !expired.includes(q));
      log('info', 'planner lines dropped', { count: expired.length });
    }
    if (!t || this.queue.length === 0) return null;
    const winId = this.findWindow(t);
    if (!winId) return null;
    this.openingUntil = 0;
    const status = this.deps.statusOf(winId);
    if (this.awaiting) {
      const a = this.awaiting;
      const left = a.winId !== winId || status !== 'idle';
      const graceOver = a.submitted && now - a.since > SUBMIT_GRACE_MS;
      const stale = now - a.since > QUEUE_TTL_MS;
      if (!(left || graceOver || stale)) return null;
      if (left && status !== 'idle') {
        // taken: wait for idle again before the next line
        this.awaiting = null;
        return null;
      }
      this.awaiting = null;
    }
    if (status !== 'idle') return null;
    const next = this.queue.shift()!;
    this.deps.ptys.input(winId, `${CTRL_U}${next.line}`);
    if (t.autoSubmit) {
      setTimeout(() => {
        if (this.deps.ptys.has(winId)) this.deps.ptys.input(winId, '\r');
      }, ENTER_DELAY_MS);
    }
    this.awaiting = { winId, since: now, submitted: t.autoSubmit };
    log('info', 'planner line typed', { command: next.line.split(' ')[0] ?? '', submitted: t.autoSubmit });
    return winId;
  }
}
