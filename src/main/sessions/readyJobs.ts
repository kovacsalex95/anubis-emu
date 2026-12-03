import { lstatSync, readdirSync, readFileSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';
import type { LaunchSpec } from '../../shared/launch';
import type { LaunchCard, MetaView } from '../../shared/meta';
import type { LaunchResult } from '../../shared/api';
import { WorkerLaunchFileSchema, type ReadyJob } from '../../shared/sessions';
import { validateSpec } from '../launch/validate';
import { log } from '../log';
import type { Store } from '../store';

/** How far and how much discovery looks under one project's `docs`. */
export const MAX_DEPTH = 4;
export const MAX_FILES = 500;
/** A bound on the folders walked per project, so a huge `docs` cannot stall main. */
export const MAX_DIRS = 2000;
export const SKIP_DIRS = new Set(['.git', 'node_modules']);
const MAX_LAUNCH_FILE_BYTES = 16 * 1024;
const RESCAN_MS = 60_000;
const POLL_MS = 3000;
const WATCH_DEBOUNCE_MS = 300;
/** Projects whose `docs` are searched: the ones with an orchestrator at work. */
export const ACTIVE_STATUSES = new Set(['running', 'waiting']);

export type DocsProject = { key: string; docs: string; orchestratorSession: string | null };

function real(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

function within(child: string, root: string): boolean {
  return child.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Every `*.launch.json` under `root` (a real path), at most `MAX_DEPTH` folders down, skipping `.git`,
 * `node_modules` and anything that is a symlink (folder or file). Stops at `MAX_FILES` files and `MAX_DIRS` folders.
 * Returns the files (sorted) and the folders walked (for `fs.watch`).
 */
export function findLaunchFiles(root: string, limits = { depth: MAX_DEPTH, files: MAX_FILES, dirs: MAX_DIRS }): { files: string[]; dirs: string[]; truncated: boolean } {
  const files: string[] = [];
  const dirs: string[] = [];
  let truncated = false;
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (dirs.length >= limits.dirs) {
      truncated = true;
      break;
    }
    dirs.push(dir);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth >= limits.depth) continue;
        queue.push({ dir: join(dir, e.name), depth: depth + 1 });
      } else if (e.isFile() && e.name.endsWith('.launch.json')) {
        if (files.length >= limits.files) {
          truncated = true;
          continue;
        }
        files.push(join(dir, e.name));
      }
    }
  }
  return { files: files.sort(), dirs, truncated };
}

/**
 * A worker launch file is valid only if its key is the project's, its name starts
 * with `<KEY> · `, its real prompt path is under the project's real `docs` path, and the spec passes `validateSpec`
 * (cwd under devRoot, the prompt a readable regular file). A bad file becomes a job with an error (dismiss only).
 */
export function readWorkerJob(file: string, project: { key: string; docsReal: string; orchestratorSession: string | null }, devRoot: string, defaultMode: string): ReadyJob {
  const empty: ReadyJob = {
    file,
    source: 'worker',
    key: project.key,
    name: '',
    cwd: '',
    promptPath: null,
    worktree: null,
    permissionMode: '',
    createdAt: null,
    note: null,
    after: null,
    orchestratorSession: project.orchestratorSession,
  };
  let raw: unknown;
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_LAUNCH_FILE_BYTES) return { ...empty, error: 'not a small regular file' };
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...empty, error: 'not valid JSON' };
  }
  const p = WorkerLaunchFileSchema.safeParse(raw);
  if (!p.success) return { ...empty, error: `invalid ${String(p.error.issues[0]?.path[0] ?? 'file')}` };
  const f = p.data;
  const job: ReadyJob = {
    ...empty,
    key: f.key,
    name: f.name,
    cwd: f.cwd,
    promptPath: f.promptPath ?? null,
    worktree: f.worktree ?? null,
    permissionMode: f.permissionMode ?? defaultMode,
    createdAt: f.createdAt ?? null,
    note: f.note ?? null,
    after: f.after ?? null,
  };
  if (f.key !== project.key) return { ...job, error: `the key is not this project's (${project.key})` };
  if (!f.name.startsWith(`${project.key} · `)) return { ...job, error: `the name does not start with “${project.key} · ”` };
  if (!f.promptPath) return { ...job, error: 'no prompt path' };
  const rp = real(f.promptPath);
  if (!rp || !within(rp, project.docsReal)) return { ...job, error: "the prompt is not under the project's docs folder" };
  const v = validateSpec(specOf(job), devRoot);
  if (!v.ok) return { ...job, error: v.error };
  return job;
}

export function specOf(c: Pick<ReadyJob, 'cwd' | 'name' | 'promptPath' | 'worktree' | 'permissionMode'>): LaunchSpec {
  return {
    cwd: c.cwd,
    name: c.name,
    ...(c.promptPath ? { promptPath: c.promptPath } : {}),
    ...(c.worktree ? { worktree: c.worktree } : {}),
    permissionMode: c.permissionMode as LaunchSpec['permissionMode'],
  };
}

/** The projects whose `docs` are searched, from a META view. */
export function docsProjects(view: MetaView | null): DocsProject[] {
  if (!view?.ok) return [];
  return view.projects
    .filter((p) => ACTIVE_STATUSES.has(p.status) && !!p.docs && p.docs.startsWith('/'))
    .map((p) => ({ key: p.key, docs: p.docs!, orchestratorSession: p.orchestratorSession }));
}

function fromCard(c: LaunchCard): ReadyJob {
  return {
    file: c.file,
    source: 'meta',
    key: c.key,
    name: c.name,
    cwd: c.cwd,
    promptPath: c.promptPath,
    worktree: c.worktree,
    permissionMode: c.permissionMode,
    createdAt: c.createdAt,
    note: null,
    after: null,
    orchestratorSession: null,
    ...(c.error ? { error: c.error } : {}),
  };
}

type Deps = {
  store: Store;
  /** META's snapshot (cached by the bridge). */
  snapshot: () => Promise<MetaView>;
  /** META's own `/start` cards, read and checked by the bridge as before. */
  metaCards: () => LaunchCard[];
  metaLaunch: (winId: string, file: string) => Promise<LaunchResult>;
  metaDismiss: (file: string) => void;
  launch: (winId: string, spec: LaunchSpec) => Promise<LaunchResult>;
  push: (jobs: ReadyJob[]) => void;
  /** Off in unit tests. */
  watch?: boolean;
};

/**
 * Ready jobs: worker launch files under each running or waiting project's `docs`, plus META's own
 * cards. Found by a walk at start, on every `fs.watch` event in a walked folder, and every 60 s (which also picks up
 * new projects from the snapshot). Pushed to the page when the list changes.
 */
export class ReadyJobs {
  private projects: (DocsProject & { docsReal: string; files: string[] })[] = [];
  private watchers = new Map<string, FSWatcher>();
  private rescanTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private last = '';
  /** META's and the dev root's paths at the last rescan: a change in Settings rescans at the next poll. */
  private roots = '';

  constructor(private readonly deps: Deps) {}

  start(): void {
    void this.rescan();
    this.rescanTimer = setInterval(() => void this.rescan(), RESCAN_MS);
    // META's cards have no watcher of their own (the bridge polls them): follow them at the same pace.
    this.pollTimer = setInterval(() => {
      if (this.rootsSig() !== this.roots) void this.rescan();
      else this.publish();
    }, POLL_MS);
    this.rescanTimer.unref?.();
    this.pollTimer.unref?.();
  }

  stop(): void {
    if (this.rescanTimer) clearInterval(this.rescanTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.debounce) clearTimeout(this.debounce);
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
  }

  /** Re-reads the project list from the snapshot and walks every project's `docs`. */
  private rootsSig(): string {
    const s = this.deps.store.get().settings;
    return `${s.metaRoot}\0${s.devRoot}`;
  }

  async rescan(): Promise<void> {
    this.roots = this.rootsSig();
    let view: MetaView | null = null;
    try {
      view = await this.deps.snapshot();
    } catch {
      view = null;
    }
    // A failed snapshot keeps the last project list rather than dropping every ghost for a minute.
    if (view?.ok) {
      this.projects = docsProjects(view).flatMap((p) => {
        const docsReal = real(p.docs);
        return docsReal ? [{ ...p, docsReal, files: [] as string[] }] : [];
      });
    }
    this.walk();
    this.publish();
  }

  private walk(): void {
    const wanted = new Set<string>();
    for (const p of this.projects) {
      const found = findLaunchFiles(p.docsReal);
      if (found.truncated) log('warn', 'ready jobs: discovery cut short', { key: p.key, files: found.files.length, dirs: found.dirs.length });
      p.files = found.files;
      for (const d of found.dirs) wanted.add(d);
    }
    if (this.deps.watch === false) return;
    for (const [dir, w] of this.watchers) {
      if (!wanted.has(dir)) {
        w.close();
        this.watchers.delete(dir);
      }
    }
    for (const dir of wanted) {
      if (this.watchers.has(dir)) continue;
      try {
        const w = watch(dir, { persistent: false }, () => this.onChange());
        w.on('error', () => {
          w.close();
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, w);
      } catch {
        // A folder that vanished: the next rescan drops it.
      }
    }
  }

  private onChange(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.walk();
      this.publish();
    }, WATCH_DEBOUNCE_MS);
  }

  /** Every unhandled ready job: worker files (re-read now) and META's cards. */
  list(): ReadyJob[] {
    const st = this.deps.store.get();
    const handled = new Set(st.handledLaunchFiles);
    // A file under several projects' docs (nested or shared folders) belongs to the project whose key it carries;
    // a "wrong key" error is shown only when no project claims it.
    const claims = new Map<string, typeof this.projects>();
    for (const p of this.projects) {
      for (const file of p.files) {
        if (!handled.has(file)) claims.set(file, [...(claims.get(file) ?? []), p]);
      }
    }
    const out: ReadyJob[] = [];
    for (const [file, ps] of claims) {
      const reads = ps.map((p) => readWorkerJob(file, p, st.settings.devRoot, st.settings.defaultPermissionMode));
      out.push(reads.find((j) => !j.error?.startsWith('the key is not')) ?? reads[0]!);
    }
    const seen = new Set(out.map((j) => j.file));
    for (const c of this.deps.metaCards()) if (!seen.has(c.file)) out.push(fromCard(c));
    return out;
  }

  private publish(): void {
    const jobs = this.list();
    const sig = JSON.stringify(jobs);
    if (sig === this.last) return;
    this.last = sig;
    this.deps.push(jobs);
  }

  private markHandled(file: string): void {
    this.deps.store.update((s) => ({
      ...s,
      handledLaunchFiles: [...s.handledLaunchFiles.filter((f) => f !== file), file].slice(-5000),
    }));
    this.publish();
  }

  /** Launches a job into `winId` (a new window the page opened in the job's cwd). Main re-reads and re-checks the file. */
  async launch(winId: string, file: string): Promise<LaunchResult> {
    const job = this.list().find((j) => j.file === file);
    if (!job) return { ok: false, error: 'this ready job is gone' };
    if (job.error) return { ok: false, error: job.error };
    if (job.source === 'meta') {
      const res = await this.deps.metaLaunch(winId, file);
      this.publish();
      return res;
    }
    const res = await this.deps.launch(winId, specOf(job));
    if (res.ok) {
      this.markHandled(file);
      log('info', 'ready job launched', { key: job.key });
    }
    return res;
  }

  dismiss(file: string): void {
    const job = this.list().find((j) => j.file === file);
    if (!job) return;
    if (job.source === 'meta') {
      this.deps.metaDismiss(file);
      this.publish();
      return;
    }
    this.markHandled(file);
  }
}
