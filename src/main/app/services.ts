import { join } from 'node:path';
import type { Win } from '../../shared/state';
import type { StatusMap } from '../../shared/status';
import type { MetaView } from '../../shared/meta';
import { JiraService, type TokenCrypto } from '../jira/service';
import { cleanPrompts, Launcher } from '../launch/launcher';
import { log } from '../log';
import { MetaBridge } from '../meta/bridge';
import { ProjectsStore } from '../projects/store';
import { ProviderHost } from '../providers/host';
import { PtyManager } from '../pty';
import { ReadyJobs } from '../sessions/readyJobs';
import { StatusEngine } from '../status/engine';
import { Store } from '../store';
import { hfs } from '../host/fs';
import { applySettingsPreset, presetRoots, type SettingsPreset } from '../../shared/distribution';
import type { Host } from '../host';
import type { Page } from './page';

/** Everything main runs, built once at start. IPC registration and the quit flow take this. */
export type Services = {
  store: Store;
  ptys: PtyManager;
  status: StatusEngine;
  launcher: Launcher;
  meta: MetaBridge;
  readyJobs: ReadyJobs;
  jira: JiraService;
  /** The built-in projects (their `docsDir` feeds the ready jobs). */
  projects: ProjectsStore;
  /** The provider host: its snapshot replaces META's when a provider is active. */
  providers: ProviderHost;
  /** The active provider's snapshot, else META's. */
  projectsSnapshot(force: boolean): Promise<MetaView>;
  page: Page;
  host: Host;
  /** `claude --version`, read once at start; null when claude is missing or the call failed. */
  claudeVersion: Promise<string | null>;
  start(): void;
  stop(): void;
};

/** `claude --version` in the shells' world (no shell, 10 s). */
async function readClaudeVersion(host: Host, claudePath: string | null): Promise<string | null> {
  if (!claudePath) return null;
  try {
    const v = /^\s*(\d+\.\d+[\w.-]*)/.exec(await host.exec(claudePath, ['--version'], { timeoutMs: 10_000, maxBuffer: 64 * 1024 }))?.[1] ?? null;
    if (!v) log('warn', 'claude --version unreadable');
    return v;
  } catch {
    log('warn', 'claude --version failed');
    return null;
  }
}

export type ServicesOptions = {
  userData: string;
  crypto: TokenCrypto;
  /** Tests only: the fake Jira's fetch (jira/fake.ts). */
  jiraFetch?: typeof fetch;
  page: Page;
  /** Initialised, and set as the current Host. */
  host: Host;
  /** A window entered needs-you (desktop notification). */
  onNeedsYou: (win: Win) => void;
  /** A window's session finished a turn (busy → idle). */
  onFinished: (win: Win) => void;
  /** Anubis's `providers/meta` (for Install META… and upgrades) and the app version. */
  metaSrc?: string;
  /** A distribution's settings preset for a fresh profile (stored values win). */
  preset?: SettingsPreset;
  /** A distribution's bundled provider folders, on this machine. */
  bundledProviders?: string[];
  appVersion?: string;
};

export async function createServices(o: ServicesOptions): Promise<Services> {
  const { page, host } = o;
  const preset = o.preset ?? {};
  const store = new Store(join(o.userData, 'state.json'), {
    prepare: (raw) => applySettingsPreset(raw, preset, presetRoots(preset, host.home, (p) => hfs.isDir(p))),
  });
  const projects = new ProjectsStore(join(o.userData, 'projects.json'), () => store.get().settings.workspaceRoots, () => host.home);
  const ptys = new PtyManager(() => host);
  const claudePath = await host.findClaude();
  if (!claudePath) log('warn', 'claude not found');
  const pushWindows = (wins: Win[]) => page.send('state:windows', wins);

  // The status engine and META's bridge call each other (a status change may release a queued /start); `meta` is
  // assigned before the engine starts.
  let meta: MetaBridge | null = null;
  let readyJobs: ReadyJobs | null = null;
  let providers: ProviderHost | null = null;
  const status = new StatusEngine({
    store,
    ptys,
    claudePath,
    pushStatuses: (m: StatusMap) => {
      page.send('status:update', m);
      meta?.onStatuses();
      providers?.onStatuses();
    },
    pushWindows,
    onNeedsYou: o.onNeedsYou,
    onFinished: o.onFinished,
    procs: host.processes,
    // Each process query on Windows starts wsl.exe: half the pace there.
    tickMs: host.kind === 'wsl' ? 2000 : 1000,
  });
  // Starter prompts given as text live in the app's state folder, where the shells run; old ones go at start.
  const promptsDir = () => `${host.appDirs().state}/prompts`;
  cleanPrompts(promptsDir());
  const launcher = new Launcher({ ptys, store, pushWindows, onTyped: (winId) => status.markTyped(winId), promptsDir });
  meta = new MetaBridge({
    store,
    ptys,
    launch: (winId, spec) => launcher.launch(winId, spec),
    statusOf: (winId) => status.statusOf(winId),
    pushCards: (cards) => {
      page.send('meta:cards', cards);
      readyJobs?.refresh();
    },
    reveal: (winId) => page.send('window:reveal', winId),
  });
  const bridge = meta;
  const provHost = new ProviderHost({
    store,
    ptys,
    statusOf: (winId) => status.statusOf(winId),
    launch: (winId, spec, opts) => launcher.launch(winId, spec, opts),
    reveal: (winId) => page.send('window:reveal', winId),
    send: (channel, payload) => page.send(channel, payload),
    ...(o.metaSrc ? { metaSrc: o.metaSrc } : {}),
    ...(o.appVersion ? { appVersion: o.appVersion } : {}),
  });
  providers = provHost;
  const bundled = (o.bundledProviders ?? []).flatMap((d) => {
    const p = host.fromHostPath(d);
    if (!p) log('warn', 'bundled provider not reachable from the shells');
    return p ? [p] : [];
  });
  if (bundled.length > 0) provHost.syncBundled(bundled);
  const projectsSnapshot = (force: boolean) => (provHost.activeEntry() ? provHost.snapshot(force) : bridge.snapshot(force));
  const jobs = new ReadyJobs({
    store,
    snapshot: () => projectsSnapshot(false),
    metaCards: () => bridge.cards(),
    metaLaunch: (winId, file) => bridge.launchCard(winId, file),
    metaDismiss: (file) => bridge.dismissCard(file),
    launch: (winId, spec) => launcher.launch(winId, spec),
    push: (list) => page.send('sessions:jobs', list),
    extraDocs: () =>
      projects
        .all()
        .filter((p) => p.status === 'active' && p.docsDir)
        .map((p) => ({ key: p.key, docs: p.docsDir!, orchestratorSession: `${p.key} · orch` })),
  });
  readyJobs = jobs;
  projects.onChange(() => void jobs.rescan());
  const jira = new JiraService({ store, crypto: o.crypto, ...(o.jiraFetch ? { fetch: o.jiraFetch } : {}) });

  return {
    store,
    ptys,
    status,
    launcher,
    meta: bridge,
    readyJobs: jobs,
    jira,
    projects,
    providers: provHost,
    projectsSnapshot,
    page,
    host,
    claudeVersion: readClaudeVersion(host, claudePath),
    start() {
      status.start();
      bridge.start();
      jobs.start();
    },
    stop() {
      status.stop();
      bridge.stop();
      jobs.stop();
      store.flushNow();
      ptys.closeAll();
    },
  };
}
