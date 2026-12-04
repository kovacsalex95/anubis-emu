import { posix } from 'node:path';
import { LaunchFileSchema, orchestratorList, type LaunchCard, type MetaProject, type MetaView } from '../../shared/meta';
import {
  ACTION_TIMEOUT_MS,
  ActionResultSchema,
  MAX_PROVIDERS,
  ProviderProjectSchema,
  ProviderSnapshotSchema,
  SNAPSHOT_TIMEOUT_MS,
  lineAllowed,
  type ActionInput,
  type Capability,
  type Manifest,
  type PageActionResult,
  type ProviderEntry,
  type ProviderInfo,
  type ProviderPreview,
  type InstallInput,
  type InstallResult,
  type UpgradePlan,
  type UpgradeResult,
} from '../../shared/provider';
import type { LaunchSpec } from '../../shared/launch';
import type { LaunchResult } from '../../shared/api';
import type { WinStatus } from '../../shared/status';
import { isWithin } from '../fsutil';
import { hfs } from '../host/fs';
import { validateSpec } from '../launch/validate';
import { errText, log } from '../log';
import type { PtyManager } from '../pty';
import type { Store } from '../store';
import { PlannerQueue, type PlannerTarget } from './planner';
import { runCommand, type RunResult } from './run';
import { changedFiles, check, preview, type Checked } from './trust';
import { applyUpgrade, installMeta, isMetaFolder, metaVersion, planUpgrade, templateVersion, type Exec } from './metaInstall';

const SNAPSHOT_TTL_MS = 55_000;
const MAX_LAUNCH_FILE_BYTES = 16 * 1024;

type Deps = {
  store: Store;
  ptys: PtyManager;
  statusOf: (winId: string) => WinStatus | undefined;
  /** Types a launch line; `extraRoots` lets the planner start in the provider folder, `submit` presses Enter. */
  launch: (winId: string, spec: LaunchSpec, opts?: { extraRoots?: string[]; submit?: boolean }) => Promise<LaunchResult>;
  reveal?: (winId: string) => void;
  /** Main → page pushes: `providers:changed`, `providers:planner`. */
  send?: (channel: string, payload: unknown) => void;
  run?: (argv: readonly string[], cwd: string, opts: { timeoutMs: number; input?: string }) => Promise<RunResult>;
  now?: () => number;
  /** Anubis's `providers/meta` (MANIFEST.code + template/, on this machine) and the app version for the install commit. */
  metaSrc?: string;
  appVersion?: string;
  exec?: Exec;
};

const { join } = posix;
const real = (p: string) => hfs.real(p);
const within = (child: string, root: string) => isWithin(child, root);

/** Whether the manifest has a capability (the page's buttons follow them). */
function has(m: Manifest, c: Capability): boolean {
  return m.capabilities.includes(c);
}

/** A provider id from its name: a slug, unique among the stored ones. */
export function providerId(name: string, taken: ReadonlySet<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'provider';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** The page's view of a provider snapshot: the same shape as META's (so the views, Next and the Jira badges work). */
export function toProviderView(raw: unknown, provider: { id: string; name: string; capabilities: string[] }, fetchedAt: number): MetaView {
  const s = ProviderSnapshotSchema.safeParse(raw);
  if (!s.success) return { ok: false, error: `${provider.name}: the snapshot has an unexpected shape`, fetchedAt };
  const errors = s.data.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)).slice(0, 200));
  const projects: MetaProject[] = [];
  const seen = new Set<string>();
  for (const item of s.data.projects) {
    const p = ProviderProjectSchema.safeParse(item);
    if (!p.success) {
      errors.push(`a project was dropped (${String(p.error.issues[0]?.path.join('.') ?? '?')} invalid)`);
      continue;
    }
    const x = p.data;
    if (seen.has(x.key)) continue;
    seen.add(x.key);
    projects.push({
      key: x.key,
      title: x.title,
      status: x.status,
      since: x.since ?? null,
      nextStep: x.nextStep ?? null,
      needsYou: x.needsYou ?? null,
      rank: x.priority ?? null,
      waitingOn: x.waitingOn ?? [],
      inboxNew: 0,
      sessions: [],
      docs: x.docs ?? null,
      orchestratorSessions: orchestratorList(x.orchestratorSessions, x.orchestratorSession),
      repos: x.repos ?? [],
      assignee: x.assignee ?? null,
      reassigned: x.reassigned ?? null,
      canStart: x.canStart ?? null,
      canStartReasons: x.canStartReasons ?? [],
    });
  }
  const order = s.data.statuses;
  projects.sort(
    (a, b) =>
      (a.rank ?? 1e6) - (b.rank ?? 1e6) || (order.indexOf(a.status) + 1 || 99) - (order.indexOf(b.status) + 1 || 99) || a.key.localeCompare(b.key),
  );
  return {
    ok: true,
    generatedAt: s.data.generatedAt ?? null,
    fetchedAt,
    projects,
    errors,
    provider: { id: provider.id, name: provider.name, capabilities: provider.capabilities, statuses: order },
  };
}

/**
 * The provider host. Trust (hashes checked before every run), the two commands run with limits, the protocol
 * parsed with zod, the result kinds, the `typePatterns` check and the planner queue. One active provider.
 */
export class ProviderHost {
  private cache: MetaView | null = null;
  /** The distribution's bundled provider folders (real shell paths), set by `syncBundled`. */
  private bundled = new Set<string>();
  private inflight: Promise<MetaView> | null = null;
  private gen = 0;
  readonly planner: PlannerQueue;

  constructor(private readonly deps: Deps) {
    this.planner = new PlannerQueue({
      store: deps.store,
      ptys: deps.ptys,
      statusOf: deps.statusOf,
      target: () => this.plannerTarget(),
      reveal: deps.reveal,
      onQueue: (n) => this.pushPlanner(n),
      now: deps.now,
    });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private entries(): ProviderEntry[] {
    return this.deps.store.get().settings.providers;
  }

  /** The active provider's stored entry (paused or not), or null. */
  activeEntry(): ProviderEntry | null {
    const { providers, activeProvider } = this.deps.store.get().settings;
    return providers.find((p) => p.id === activeProvider) ?? null;
  }

  private save(fn: (list: ProviderEntry[], active: string) => { list: ProviderEntry[]; active: string }): void {
    this.deps.store.update((s) => {
      const r = fn(s.settings.providers, s.settings.activeProvider);
      return { ...s, settings: { ...s.settings, providers: r.list, activeProvider: r.active } };
    });
    this.invalidate();
    this.deps.send?.('providers:changed', this.list());
  }

  invalidate(): void {
    this.gen++;
    this.cache = null;
    this.inflight = null;
  }

  list(): ProviderInfo[] {
    const active = this.deps.store.get().settings.activeProvider;
    return this.entries().map((e) => {
      const c = check(e);
      const m = c.state === 'missing' ? null : c.manifest;
      return {
        id: e.id,
        dir: e.dir,
        name: e.name,
        description: m?.description ?? '',
        active: e.id === active,
        autoSubmit: e.autoSubmit,
        state: c.state,
        changed: c.state === 'paused' ? c.changed : [],
        error: c.state === 'missing' ? c.error : null,
        capabilities: m?.capabilities ?? [],
        planner: m?.planner ? { sessionName: m.planner.sessionName, typePatterns: [...m.planner.typePatterns] } : null,
        upgrade: this.upgradeOf(e.dir),
        bundled: this.bundled.has(e.dir),
      };
    });
  }

  /** "Upgrade available": a META folder whose version is older than Anubis's template. */
  private upgradeOf(dir: string): { from: number; to: number } | null {
    const src = this.deps.metaSrc;
    if (!src) return null;
    try {
      if (!isMetaFolder(dir)) return null;
      const from = metaVersion(dir);
      const to = templateVersion(src);
      return from !== null && to !== null && to > from ? { from, to } : null;
    } catch {
      return null;
    }
  }

  private providerAt(dir: string): ProviderEntry | undefined {
    const r = real(dir) ?? dir;
    return this.entries().find((e) => e.dir === r);
  }

  /** What upgrading this META folder would change. */
  async metaPlan(dir: string): Promise<UpgradePlan> {
    if (!this.deps.metaSrc) return { ok: false, error: 'this build has no META template' };
    const p = await planUpgrade(this.deps.metaSrc, dir, this.deps.exec);
    if (!p.ok) return p;
    return { ...p, providerId: this.providerAt(p.dir)?.id ?? null };
  }

  /** Applies it; a trusted provider in that folder is trusted again with the new hashes (Anubis wrote them). */
  async metaUpgrade(dir: string, fingerprint: string): Promise<UpgradeResult> {
    if (!this.deps.metaSrc) return { ok: false, error: 'this build has no META template' };
    const r = await applyUpgrade(this.deps.metaSrc, dir, fingerprint, this.deps.exec);
    log('info', 'meta upgrade', { ok: r.ok, ...(r.ok ? { from: r.from, to: r.to, committed: r.committed } : {}) });
    if (!r.ok) return r;
    const known = this.providerAt(dir);
    if (known) {
      const p = this.preview(known.dir);
      if (p.ok) this.trust(known.dir, p.fingerprint);
    }
    this.invalidate();
    this.deps.send?.('providers:changed', this.list());
    return { ...r, providerId: known?.id ?? null };
  }

  /** Installs META into a new folder and makes it the active provider (trusted: Anubis wrote it). */
  async metaInstall(input: InstallInput): Promise<InstallResult> {
    if (!this.deps.metaSrc) return { ok: false, error: 'this build has no META template' };
    const r = await installMeta(this.deps.metaSrc, input, this.deps.appVersion ?? '0.0.0', this.deps.exec);
    log('info', 'meta install', { ok: r.ok, ...(r.ok ? { committed: r.committed } : {}) });
    if (!r.ok) return r;
    const p = this.preview(r.dir);
    if (!p.ok) return { ok: false, error: `installed in ${r.dir}, but it cannot be read as a provider: ${p.error}` };
    const t = this.trust(r.dir, p.fingerprint);
    if (!t.ok) return t;
    this.setActive(t.id);
    return { ok: true, dir: r.dir, id: t.id, committed: r.committed, warning: r.warning };
  }

  preview(dir: string): ProviderPreview {
    const r = real(dir) ?? dir;
    return preview(dir, this.entries().find((e) => e.dir === r));
  }

  /**
   * "Trust": stores the folder and its hashes. Refused when anything changed since the preview the user saw (`fingerprint`).
   * A new provider becomes the active one when none is active.
   */
  trust(dir: string, fingerprint: string): { ok: true; id: string } | { ok: false; error: string } {
    return this.record(dir, fingerprint, true);
  }

  /**
   * A distribution's bundled providers (shell paths): listed as trusted with the files this build shipped, never made
   * active on their own. Their hashes are taken again at every start, as an app update replaces the files.
   */
  syncBundled(dirs: readonly string[]): void {
    for (const dir of dirs) {
      const p = this.preview(dir);
      if (!p.ok) {
        log('warn', 'bundled provider unreadable', { error: p.error });
        continue;
      }
      this.bundled.add(p.dir);
      const known = this.entries().find((e) => e.dir === p.dir);
      if (known && changedFiles(known.hashes, Object.fromEntries(p.files.map((f) => [f.path, f.sha256]))).length === 0) continue;
      const r = this.record(p.dir, p.fingerprint, false);
      if (!r.ok) log('warn', 'bundled provider not listed', { error: r.error });
    }
  }

  private record(dir: string, fingerprint: string, activate: boolean): { ok: true; id: string } | { ok: false; error: string } {
    const p = this.preview(dir);
    if (!p.ok) return p;
    if (p.fingerprint !== fingerprint) return { ok: false, error: 'the provider changed since you looked: review it again' };
    const known = this.entries().find((e) => e.dir === p.dir);
    if (!known && this.entries().length >= MAX_PROVIDERS) return { ok: false, error: `at most ${MAX_PROVIDERS} providers` };
    const id = known?.id ?? providerId(p.name, new Set(this.entries().map((e) => e.id)));
    const entry: ProviderEntry = {
      id,
      dir: p.dir,
      name: p.name,
      hashes: Object.fromEntries(p.files.map((f) => [f.path, f.sha256])),
      autoSubmit: known?.autoSubmit ?? true,
      trustedAt: new Date(this.now()).toISOString(),
    };
    this.save((list, active) => ({
      list: known ? list.map((e) => (e.id === id ? entry : e)) : [...list, entry],
      active: activate ? active || id : active,
    }));
    log('info', 'provider trusted', { id, files: p.files.length, again: !!known });
    return { ok: true, id };
  }

  /** Forgets the provider. The folder is never touched. */
  remove(id: string): { ok: true } | { ok: false; error: string } {
    const e = this.entries().find((x) => x.id === id);
    if (!e) return { ok: false, error: 'unknown provider' };
    if (this.bundled.has(e.dir)) return { ok: false, error: 'this provider ships with the app and cannot be removed' };
    this.save((list, active) => ({ list: list.filter((e) => e.id !== id), active: active === id ? '' : active }));
    this.planner.clear();
    log('info', 'provider removed', { id });
    return { ok: true };
  }

  setActive(id: string): { ok: true } | { ok: false; error: string } {
    if (id !== '' && !this.entries().some((e) => e.id === id)) return { ok: false, error: 'unknown provider' };
    this.save((list) => ({ list, active: id }));
    this.planner.clear();
    return { ok: true };
  }

  setAutoSubmit(id: string, on: boolean): { ok: true } | { ok: false; error: string } {
    if (!this.entries().some((e) => e.id === id)) return { ok: false, error: 'unknown provider' };
    this.save((list, active) => ({ list: list.map((e) => (e.id === id ? { ...e, autoSubmit: on } : e)), active }));
    return { ok: true };
  }

  /** The active provider, checked: its manifest when it may run, else the reason it may not. */
  private ready(): { ok: true; entry: ProviderEntry; manifest: Manifest; dir: string } | { ok: false; error: string; checked?: Checked } {
    const entry = this.activeEntry();
    if (!entry) return { ok: false, error: 'no active provider' };
    const c = check(entry);
    if (c.state === 'missing') return { ok: false, error: `${entry.name}: ${c.error}`, checked: c };
    if (c.state === 'paused') return { ok: false, error: `${entry.name} changed since you trusted it: review it in Settings → Providers`, checked: c };
    return { ok: true, entry, manifest: c.manifest, dir: c.dir };
  }

  private plannerTarget(): PlannerTarget | null {
    const r = this.ready();
    if (!r.ok || !r.manifest.planner) return null;
    return { providerId: r.entry.id, name: r.entry.name, sessionName: r.manifest.planner.sessionName, cwd: join(r.dir, r.manifest.planner.cwd), autoSubmit: r.entry.autoSubmit };
  }

  private pushPlanner(n: number): void {
    const e = this.activeEntry();
    this.deps.send?.('providers:planner', { providerId: e?.id ?? '', name: e?.name ?? '', queued: n });
  }

  private run(argv: readonly string[], cwd: string, timeoutMs: number, input?: string): Promise<RunResult> {
    return (this.deps.run ?? runCommand)(argv, cwd, { timeoutMs, ...(input !== undefined ? { input } : {}) });
  }

  async snapshot(force = false): Promise<MetaView> {
    if (!force && this.cache && this.now() - this.cache.fetchedAt < SNAPSHOT_TTL_MS) return this.cache;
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
    const now = this.now();
    const r = this.ready();
    if (!r.ok) return { ok: false, error: r.error, fetchedAt: now, ...(r.error === 'no active provider' ? { notConfigured: true } : {}) };
    if (!has(r.manifest, 'projects')) return { ok: false, error: `${r.entry.name} has no project list`, fetchedAt: now };
    const out = await this.run(r.manifest.commands.snapshot, r.dir, SNAPSHOT_TIMEOUT_MS);
    if (!out.ok) {
      log('warn', 'provider snapshot failed', { id: r.entry.id, err: out.error });
      return { ok: false, error: `provider error: ${out.error}`, fetchedAt: now };
    }
    let json: unknown;
    try {
      json = JSON.parse(out.stdout);
    } catch {
      return { ok: false, error: 'provider error: the snapshot is not JSON', fetchedAt: now };
    }
    return toProviderView(json, { id: r.entry.id, name: r.entry.name, capabilities: r.manifest.capabilities }, now);
  }

  /** Runs an action and handles its result. Never throws. */
  async action(input: ActionInput): Promise<PageActionResult> {
    const r = this.ready();
    if (!r.ok) return { ok: false, error: r.error };
    if (!has(r.manifest, input.action as Capability)) return { ok: false, error: `${r.entry.name} cannot ${input.action}` };
    const out = await this.run(r.manifest.commands.action, r.dir, ACTION_TIMEOUT_MS, JSON.stringify(input));
    if (!out.ok) {
      log('warn', 'provider action failed', { id: r.entry.id, action: input.action, err: out.error });
      return { ok: false, error: `provider error: ${out.error}` };
    }
    let json: unknown;
    try {
      json = JSON.parse(out.stdout);
    } catch {
      return { ok: false, error: 'provider error: the answer is not JSON' };
    }
    const p = ActionResultSchema.safeParse(json);
    if (!p.success) return { ok: false, error: 'provider error: the answer has an unexpected shape' };
    const res = p.data;
    log('info', 'provider action', { id: r.entry.id, action: input.action, kind: res.kind });
    switch (res.kind) {
      case 'error':
        return { ok: false, error: res.message || `${r.entry.name} refused` };
      case 'done':
        if (res.refresh) this.invalidate();
        return { ok: true, kind: 'done', message: res.message };
      case 'list':
        return { ok: true, kind: 'list', items: res.items.filter((i) => has(r.manifest, i.action as Capability)) };
      case 'type': {
        const patterns = r.manifest.planner?.typePatterns ?? [];
        if (!r.manifest.planner || !lineAllowed(res.line, patterns)) {
          log('warn', 'provider line refused', { id: r.entry.id, action: input.action });
          return { ok: false, error: `${r.entry.name} asked to type a line outside its declared patterns: refused` };
        }
        const q = this.planner.enqueue(res.line);
        if ('error' in q) return { ok: false, error: q.error };
        return { ok: true, kind: 'type', line: res.line, providerName: r.entry.name, ...q };
      }
      case 'launch': {
        const card = this.readLaunch(res.launchFile, r.dir);
        if (card.error) return { ok: false, error: `launch file: ${card.error}` };
        return { ok: true, kind: 'launch', card };
      }
    }
  }

  /** The folders a provider launch file and its prompt may be in: the provider folder and the snapshot's docs. */
  private launchRoots(dir: string): string[] {
    const docs = this.cache?.ok ? this.cache.projects.flatMap((p) => (p.docs ? [p.docs] : [])) : [];
    return [dir, ...docs].flatMap((d) => {
      const rp = real(d);
      return rp ? [rp] : [];
    });
  }

  /** Reads a provider's launch file with the contract's rules (docs/contracts/launch-file.md). */
  readLaunch(file: string, dir: string): LaunchCard {
    const st = this.deps.store.get();
    const bad = (error: string): LaunchCard => ({ file, key: '', name: '', cwd: '', promptPath: null, worktree: null, permissionMode: '', createdAt: null, error });
    const rf = real(file);
    const roots = this.launchRoots(dir);
    if (!rf || !roots.some((r) => within(rf, r))) return bad("not in the provider's folder or a project's docs");
    let raw: unknown;
    try {
      const s = hfs.lstat(rf);
      if (!s?.isFile() || s.size > MAX_LAUNCH_FILE_BYTES) return bad('not a small regular file');
      raw = JSON.parse(hfs.readText(rf));
    } catch {
      return bad('not valid JSON');
    }
    const p = LaunchFileSchema.safeParse(raw);
    if (!p.success) return bad(`invalid ${String(p.error.issues[0]?.path[0] ?? 'file')}`);
    const f = p.data;
    const card: LaunchCard = {
      file: rf,
      key: f.key,
      name: f.name,
      cwd: f.cwd,
      promptPath: f.promptPath ?? null,
      worktree: f.worktree ?? null,
      permissionMode: f.permissionMode ?? st.settings.defaultPermissionMode,
      createdAt: f.createdAt ?? null,
    };
    if (f.promptPath) {
      const rp = real(f.promptPath);
      if (!rp || !roots.some((r) => within(rp, r))) return { ...card, error: "the prompt is not in the provider's folder or a project's docs" };
    }
    const v = validateSpec(specOf(card), st.settings.workspaceRoots);
    if (!v.ok) return { ...card, error: v.error };
    return card;
  }

  /** Launches a launch file an action returned, into a new window the page opened. Main reads the file again. */
  async launchFile(winId: string, file: string): Promise<LaunchResult> {
    const r = this.ready();
    if (!r.ok) return { ok: false, error: r.error };
    const card = this.readLaunch(file, r.dir);
    if (card.error) return { ok: false, error: card.error };
    return this.deps.launch(winId, specOf(card));
  }

  /** What the page needs to open the planner window: its folder, name and the provider's. */
  plannerSpec(): { ok: true; cwd: string; name: string; providerName: string } | { ok: false; error: string } {
    const t = this.plannerTarget();
    if (!t) return { ok: false, error: 'no planner (the provider has none, or it is paused)' };
    const cwd = real(t.cwd);
    if (!cwd) return { ok: false, error: 'the planner folder is gone' };
    return { ok: true, cwd, name: t.sessionName, providerName: t.name };
  }

  /** Types `claude -n "<sessionName>"` into the page's new planner window and submits it. */
  async launchPlanner(winId: string): Promise<LaunchResult> {
    const s = this.plannerSpec();
    if (!s.ok) return s;
    const mode = this.deps.store.get().settings.defaultPermissionMode;
    const res = await this.deps.launch(winId, { cwd: s.cwd, name: s.name, permissionMode: mode }, { extraRoots: [s.cwd], submit: true });
    if (res.ok) this.planner.opened();
    return res;
  }

  onStatuses(): void {
    try {
      this.planner.onStatuses();
    } catch (err) {
      log('error', 'planner queue failed', { err: errText(err).slice(0, 200) });
    }
  }
}

function specOf(c: Pick<LaunchCard, 'cwd' | 'name' | 'promptPath' | 'worktree' | 'permissionMode'>): LaunchSpec {
  return {
    cwd: c.cwd,
    name: c.name,
    ...(c.promptPath ? { promptPath: c.promptPath } : {}),
    ...(c.worktree ? { worktree: c.worktree } : {}),
    permissionMode: c.permissionMode as LaunchSpec['permissionMode'],
  };
}
