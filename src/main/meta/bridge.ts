import { posix } from 'node:path';
import { host } from '../host';
import { hfs } from '../host/fs';
import { isWithin } from '../fsutil';
import { markHandled, ParseCache, specOf } from '../launchFiles';
import { KEY_RE, LaunchFileSchema, orchestratorList, SnapshotSchema, type LaunchCard, type MetaProject, type MetaView, type Snapshot, type StartViaMetaResult } from '../../shared/meta';
import type { WinStatus } from '../../shared/status';
import type { LaunchResult } from '../../shared/api';
import { validateSpec } from '../launch/validate';
import { CLEAR_LINE } from '../launch/quote';
import { metaCommandLine } from '../../shared/viewsApi';
import { log, errText } from '../log';
import type { PtyManager } from '../pty';
import type { Store } from '../store';

const SNAPSHOT_TTL_MS = 55_000;
const SNAPSHOT_TIMEOUT_MS = 30_000;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_LAUNCH_FILE_BYTES = 16 * 1024;
/** How long a queued `/start` waits for a newly launched META to become idle (decisions.md "Queued /start"). */
export const PENDING_START_MS = 10 * 60_000;

type Deps = {
  store: Store;
  ptys: PtyManager;
  launch: (winId: string, spec: unknown) => Promise<LaunchResult>;
  statusOf: (winId: string) => WinStatus | undefined;
  pushCards: (cards: LaunchCard[]) => void;
  runSnapshot?: (metaRoot: string) => Promise<string>;
  /** Show a window in the page (main → page `window:reveal`). */
  reveal?: (winId: string) => void;
  now?: () => number;
};


const join = posix.join;
const real = (p: string) => hfs.real(p);

/** `python3 scripts/snapshot.py --json` in META's folder, in the shells' world (WSL on Windows). */
function defaultRunSnapshot(metaRoot: string): Promise<string> {
  return host().exec('python3', [join(metaRoot, 'scripts', 'snapshot.py'), '--json'], { cwd: metaRoot, timeoutMs: SNAPSHOT_TIMEOUT_MS, maxBuffer: MAX_SNAPSHOT_BYTES });
}

/** The page's view of a snapshot: projects in priority order, each with its live sessions. */
export function toView(s: Snapshot, fetchedAt: number): MetaView {
  const rank = new Map((s.priorities?.items ?? []).map((i) => [i.key, i.rank]));
  const projects: MetaProject[] = Object.values(s.projects).map((p) => ({
    key: p.key,
    title: p.title,
    status: p.status,
    since: p.since ?? null,
    nextStep: p.next_step ?? null,
    needsYou: p.needs_you ?? null,
    rank: rank.get(p.key) ?? null,
    waitingOn: p.waiting_on ?? [],
    inboxNew: p.inbox_new?.length ?? 0,
    sessions: s.sessions
      .filter((x) => x.project === p.key)
      .map((x) => ({ name: x.name ?? '', status: x.status ?? '', needsYou: !!x.needs_you })),
    docs: p.docs ?? null,
    orchestratorSessions: orchestratorList(p.orchestrator_sessions, p.orchestrator_session),
    assignee: p.assignee ?? null,
    reassigned: p.reassigned ?? null,
  }));
  const order = ['running', 'planning', 'waiting', 'ready', 'candidate', 'parked', 'done'];
  projects.sort(
    (a, b) =>
      (a.rank ?? 1e6) - (b.rank ?? 1e6) ||
      (order.indexOf(a.status) + 1 || 99) - (order.indexOf(b.status) + 1 || 99) ||
      a.key.localeCompare(b.key),
  );
  const errors = s.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)).slice(0, 200));
  return { ok: true, generatedAt: s.generated_at ?? null, fetchedAt, projects, errors };
}

/**
 * metaBridge: reads META, never writes it. The snapshot comes from `snapshot.py --json`;
 * launch cards from `<metaRoot>/projects/<KEY>/prompts/*.launch.json`.
 */
export class MetaBridge {
  private pending: { key: string; label: string | null; until: number } | null = null;
  private cache: MetaView | null = null;
  private inflight: Promise<MetaView> | null = null;
  /** Bumped when META's path changes: a snapshot started before is neither cached nor returned. */
  private gen = 0;
  private lastCards = '';
  private timer: NodeJS.Timeout | null = null;
  private readonly parsed = new ParseCache<LaunchCard>();

  constructor(private readonly deps: Deps) {}

  private metaRoot(): string {
    return this.deps.store.get().settings.metaRoot;
  }

  start(): void {
    this.timer = setInterval(() => this.pollCards(), 3000);
    this.pollCards();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  invalidate(): void {
    this.gen++;
    this.cache = null;
    this.inflight = null;
    this.lastCards = '';
    this.parsed.clear();
    this.pollCards();
  }

  async snapshot(force = false): Promise<MetaView> {
    if (!force && this.cache && Date.now() - this.cache.fetchedAt < SNAPSHOT_TTL_MS) return this.cache;
    const gen = this.gen;
    const flight = (this.inflight ??= this.readSnapshot().finally(() => {
      if (this.inflight === flight) this.inflight = null;
    }));
    const view = await flight;
    if (gen !== this.gen) return this.snapshot(force);
    this.cache = view;
    return view;
  }

  private async readSnapshot(): Promise<MetaView> {
    const root = this.metaRoot();
    const now = Date.now();
    if (root === '') return { ok: false, error: 'No META folder is set.', fetchedAt: now, notConfigured: true };
    if (!hfs.exists(join(root, 'scripts', 'snapshot.py'))) {
      return { ok: false, error: `META not found at ${root} (no scripts/snapshot.py). Set META's folder in Settings.`, fetchedAt: now };
    }
    let out: string;
    try {
      out = await (this.deps.runSnapshot ?? defaultRunSnapshot)(root);
    } catch (err) {
      log('warn', 'meta snapshot failed', { err: errText(err).slice(0, 200) });
      return { ok: false, error: 'snapshot.py failed (see the log)', fetchedAt: now };
    }
    let json: unknown;
    try {
      json = JSON.parse(out);
    } catch {
      return { ok: false, error: 'snapshot.py printed something that is not JSON', fetchedAt: now };
    }
    const parsed = SnapshotSchema.safeParse(json);
    if (!parsed.success) {
      log('warn', 'meta snapshot did not parse', { path: parsed.error.issues[0]?.path.join('.') ?? '' });
      return { ok: false, error: 'snapshot.py output has an unexpected shape (source unavailable)', fetchedAt: now };
    }
    return toView(parsed.data, now);
  }

  /** Every unhandled launch file, parsed and validated. Bad files become cards with an error. */
  cards(): LaunchCard[] {
    const st = this.deps.store.get();
    const root = real(this.metaRoot());
    if (!root) return [];
    const projectsDir = join(root, 'projects');
    const handled = new Set(st.handledLaunchFiles);
    const out: LaunchCard[] = [];
    const listed: string[] = [];
    let keys: string[];
    try {
      keys = hfs.list(projectsDir);
    } catch {
      return [];
    }
    for (const key of keys) {
      if (!KEY_RE.test(key)) continue;
      const dir = join(projectsDir, key, 'prompts');
      let names: string[];
      try {
        names = hfs.list(dir).filter((n) => n.endsWith('.launch.json'));
      } catch {
        continue;
      }
      for (const n of names.sort()) {
        const file = join(dir, n);
        if (handled.has(file)) continue;
        listed.push(file);
        const sig = `${key}\0${projectsDir}\0${st.settings.workspaceRoots.join('\0')}\0${st.settings.defaultPermissionMode}`;
        out.push(this.parsed.get(file, sig, () => this.readCard(file, key, projectsDir, st.settings.workspaceRoots, st.settings.defaultPermissionMode)));
      }
    }
    this.parsed.keepOnly(listed);
    return out;
  }

  private readCard(file: string, dirKey: string, projectsDir: string, roots: readonly string[], defaultMode: string): LaunchCard {
    const bad = (error: string): LaunchCard => ({
      file,
      key: dirKey,
      name: '',
      cwd: '',
      promptPath: null,
      worktree: null,
      permissionMode: '',
      createdAt: null,
      error,
    });
    let raw: unknown;
    try {
      const st = hfs.stat(file);
      if (!st?.isFile() || st.size > MAX_LAUNCH_FILE_BYTES) return bad('not a small regular file');
      raw = JSON.parse(hfs.readText(file));
    } catch {
      return bad('not valid JSON');
    }
    const p = LaunchFileSchema.safeParse(raw);
    if (!p.success) return bad(`invalid ${String(p.error.issues[0]?.path[0] ?? 'file')}`);
    const f = p.data;
    const base = {
      file,
      key: f.key,
      name: f.name,
      cwd: f.cwd,
      promptPath: f.promptPath ?? null,
      worktree: f.worktree ?? null,
      permissionMode: f.permissionMode ?? defaultMode,
      createdAt: f.createdAt ?? null,
    };
    if (f.key !== dirKey) return { ...base, error: `the key is not its folder's (${dirKey})` };
    // META writes prompts under its own projects/ folder; a launch file may not point a session at any other file.
    if (f.promptPath) {
      const rp = real(f.promptPath);
      if (!rp || !isWithin(rp, projectsDir)) return { ...base, error: "the prompt is not in META's projects folder" };
    }
    const v = validateSpec(specOf(base), roots);
    if (!v.ok) return { ...base, error: v.error };
    return base;
  }

  /** META's cards changed (pushed to the page; the ready jobs follow). */
  private pollCards(): void {
    const cards = this.cards();
    const sig = JSON.stringify(cards);
    if (sig === this.lastCards) return;
    this.lastCards = sig;
    this.deps.pushCards(cards);
  }

  private markHandled(file: string): void {
    markHandled(this.deps.store, file);
    this.pollCards();
  }

  /** Launches a card into `winId` (a new window the page opened in the card's cwd). Main re-reads the file. */
  async launchCard(winId: string, file: string): Promise<LaunchResult> {
    const card = this.cards().find((c) => c.file === file);
    if (!card) return { ok: false, error: 'this launch card is gone' };
    if (card.error) return { ok: false, error: card.error };
    const res = await this.deps.launch(winId, specOf(card));
    if (res.ok) {
      this.markHandled(file);
      log('info', 'launch card used', { key: card.key });
    }
    return res;
  }

  dismissCard(file: string): void {
    if (!this.cards().some((c) => c.file === file)) return;
    this.markHandled(file);
  }

  /**
   * Types `/start <KEY>` (no Enter) into the running META session, or `/start <KEY> <label>` for a further
   * orchestrator. Only into a window whose Claude session is named META, runs in META's folder, and is idle.
   */
  startViaMeta(key: string, label: string | null = null): StartViaMetaResult {
    const line = metaCommandLine('start', key, label);
    if (!line) return { ok: false, error: 'not a project key' };
    const root = real(this.metaRoot());
    if (!root || !hfs.exists(join(root, 'scripts', 'snapshot.py'))) return { ok: false, error: 'META not found (Settings)' };
    const metaWins = this.deps.store.get().windows.filter((w) => real(w.cwd) === root);
    const running = metaWins.find((w) => w.claude?.name === 'META' && this.isRunning(w.id));
    if (running) {
      this.pending = null;
      const res = this.typeInto(running.id, line);
      if (res.ok) log('info', 'start via META typed', { key });
      return res;
    }
    const reusable = metaWins.find((w) => this.deps.ptys.has(w.id) && !this.isRunning(w.id));
    // Queued: once the user presses Enter on META's launch line and META is idle, onStatuses() types the /start.
    this.pending = { key, label, until: this.now() + PENDING_START_MS };
    log('info', 'start via META queued', { key });
    return { ok: false, needLaunch: true, spec: { cwd: root, name: 'META' }, ...(reusable ? { winId: reusable.id } : {}) };
  }

  /**
   * For the views' META command whitelist (`/close <KEY> done` …): types `line`, without Enter, into the
   * running, idle META session, with the same checks as `/start`. The caller owns the whitelist; this only refuses
   * anything that is not one printable line of at most 200 characters. No queue: with META not running it says so.
   */
  typeMetaLine(line: string): { ok: true; winId: string } | { ok: false; error: string; winId?: string } {
    if (!/^\/[\x20-\x7e]{1,199}$/.test(line)) return { ok: false, error: 'not a META command' };
    const root = real(this.metaRoot());
    if (!root || !hfs.exists(join(root, 'scripts', 'snapshot.py'))) return { ok: false, error: 'META not found (Settings)' };
    const running = this.deps.store
      .get()
      .windows.find((w) => real(w.cwd) === root && w.claude?.name === 'META' && this.isRunning(w.id));
    if (!running) return { ok: false, error: 'META is not running' };
    const res = this.typeInto(running.id, line);
    if (res.ok) log('info', 'META command typed', { command: line.split(' ')[0] ?? '' });
    return res;
  }

  private typeInto(winId: string, line: string): { ok: true; winId: string } | { ok: false; error: string; winId: string } {
    const s = this.deps.statusOf(winId);
    if (s !== 'idle') return { ok: false, error: `META is ${s === 'needs-you' ? 'waiting for you' : (s ?? 'not ready')}; try again when it is idle`, winId };
    if (!this.deps.ptys.has(winId)) return { ok: false, error: 'the META window has no shell', winId };
    this.deps.ptys.input(winId, `${CLEAR_LINE}${line}`);
    return { ok: true, winId };
  }

  /**
   * Called on every status change. A queued `/start` is typed, without Enter, into the META session
   * as soon as it is idle; it is dropped after PENDING_START_MS. Returns the window it typed into.
   */
  onStatuses(): string | null {
    const p = this.pending;
    if (!p) return null;
    if (this.now() > p.until) {
      this.pending = null;
      log('info', 'start via META expired', { key: p.key });
      return null;
    }
    const root = real(this.metaRoot());
    if (!root) return null;
    const win = this.deps.store
      .get()
      .windows.find((w) => real(w.cwd) === root && w.claude?.name === 'META' && this.deps.statusOf(w.id) === 'idle' && this.deps.ptys.has(w.id));
    if (!win) return null;
    this.pending = null;
    this.deps.ptys.input(win.id, `${CLEAR_LINE}${metaCommandLine('start', p.key, p.label)!}`);
    log('info', 'start via META typed', { key: p.key, queued: true });
    this.deps.reveal?.(win.id);
    return win.id;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private isRunning(winId: string): boolean {
    const s = this.deps.statusOf(winId);
    return s === 'busy' || s === 'idle' || s === 'needs-you' || s === 'starting' || s === 'unknown';
  }
}
