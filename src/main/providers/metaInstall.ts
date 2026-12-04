import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join as hostJoin } from 'node:path';
import { posix } from 'node:path';
import type { InstallInput, UpgradeChange } from '../../shared/provider';
import { sanitizeEnv } from '../env';
import { host } from '../host';
import { hfs } from '../host/fs';
import { APP_DIR_NAME } from '../host/types';
import { DEFAULT_DISTRIBUTION } from '../../shared/distribution';
import { DIST } from '../distribution';
import { eventsDirOf } from '../status/events';

/**
 * Installing Anubis's META template into a new folder, and upgrading an instance.
 * `src` is Anubis's `providers/meta` (MANIFEST.code beside template/), a folder on this machine (the app's own
 * resources). The instance is a shell path (on Windows, inside WSL): it is read and written through the Host, and git
 * and python run there. Data paths are never read, written or removed by an upgrade; a code folder is replaced whole.
 */

const { dirname, isAbsolute, join } = posix;

/** Read access to one side: the template (this machine) or the instance (the shells' world). */
type Side = {
  join(...p: string[]): string;
  list(p: string): string[];
  lstat(p: string): { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean } | null;
  readBytes(p: string): Buffer;
  real(p: string): string | null;
  exists(p: string): boolean;
};

const local: Side = {
  join: hostJoin,
  list: (p) => readdirSync(p),
  lstat: (p) => {
    try {
      return lstatSync(p);
    } catch {
      return null;
    }
  },
  readBytes: (p) => readFileSync(p),
  real: (p) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  },
  exists: (p) => existsSync(p),
};

const shell: Side = {
  join: posix.join,
  list: (p) => hfs.list(p),
  lstat: (p) => hfs.lstat(p),
  readBytes: (p) => hfs.readBytes(p),
  real: (p) => hfs.real(p),
  exists: (p) => hfs.exists(p),
};

/** Never copied, listed or removed: caches and environments a run leaves behind. */
const SKIP = new Set(['__pycache__', '.pytest_cache', '.venv', 'node_modules', '.git']);
const GIT_TIMEOUT_MS = 30_000;
const MIGRATE_TIMEOUT_MS = 30_000;

export type CodeManifest = { code: string[]; data: string[] };

const real = (p: string) => hfs.real(p);

function safeRel(p: string): boolean {
  return p !== '' && !isAbsolute(p) && !p.split('/').some((s) => s === '..' || s === '.');
}

/** `code <path>` / `data <path>` lines; a folder ends with `/`. */
export function readCodeManifest(src: string): CodeManifest {
  const out: CodeManifest = { code: [], data: [] };
  for (const raw of readFileSync(hostJoin(src, 'MANIFEST.code'), 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(code|data)\s+(\S+)$/.exec(line);
    if (!m || !safeRel(m[2]!.replace(/\/$/, ''))) throw new Error(`MANIFEST.code: bad line ${JSON.stringify(line)}`);
    out[m[1] as 'code' | 'data'].push(m[2]!);
  }
  return out;
}

/** `.meta-version` as an integer; missing = 1; unreadable = null. */
function versionOf(side: Side, dir: string): number | null {
  const f = side.join(dir, '.meta-version');
  if (!side.exists(f)) return 1;
  const n = Number(side.readBytes(f).toString('utf8').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** An instance's version (a shell path). */
export function metaVersion(dir: string): number | null {
  return versionOf(shell, dir);
}

/** The template's version (a folder on this machine). */
export function templateVersion(src: string): number | null {
  return versionOf(local, templateDir(src));
}

export function templateDir(src: string): string {
  return hostJoin(src, 'template');
}

/** A META folder: one made from the template, or an old instance from before it (`scripts/meta.py` + snapshot.py). */
export function isMetaFolder(dir: string): boolean {
  return hfs.exists(join(dir, '.meta-version')) || (hfs.exists(join(dir, 'scripts', 'meta.py')) && hfs.exists(join(dir, 'scripts', 'snapshot.py')));
}

/** Files under `base/rel` (relative to `base`, POSIX-separated), sorted; symlinks count as files, caches are skipped. */
function walk(side: Side, base: string, rel: string): string[] {
  const out: string[] = [];
  const go = (r: string) => {
    let names: string[];
    try {
      names = side.list(side.join(base, ...r.split('/')));
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (SKIP.has(n)) continue;
      const child = `${r}/${n}`;
      const st = side.lstat(side.join(base, ...child.split('/')));
      if (st?.isDirectory()) go(child);
      else if (st) out.push(child);
    }
  };
  go(rel.replace(/\/$/, ''));
  return out;
}

function fileHash(side: Side, p: string): string | null {
  try {
    const st = side.lstat(p);
    if (!st) return null;
    if (st.isSymbolicLink()) return `link:${side.real(p) ?? '?'}`;
    if (!st.isFile()) return null;
    return createHash('sha256').update(side.readBytes(p)).digest('hex');
  } catch {
    return null;
  }
}

const tplFile = (tpl: string, rel: string) => hostJoin(tpl, ...rel.split('/'));

/** The code files that differ between the template (this machine) and the instance (a shell path). Pure reads. */
export function codeChanges(tpl: string, inst: string, code: readonly string[]): UpgradeChange[] {
  const out: UpgradeChange[] = [];
  for (const c of code) {
    const files = c.endsWith('/') ? [...new Set([...walk(local, tpl, c), ...walk(shell, inst, c)])].sort() : [c];
    for (const f of files) {
      const a = fileHash(local, tplFile(tpl, f));
      const b = fileHash(shell, join(inst, f));
      if (a === null && b === null) continue;
      if (a === null) out.push({ path: f, op: 'remove' });
      else if (b === null) out.push({ path: f, op: 'add' });
      else if (a !== b) out.push({ path: f, op: 'change' });
    }
  }
  return out;
}

export type Exec = (file: string, args: readonly string[], cwd: string, timeoutMs: number) => Promise<{ ok: true; stdout: string } | { ok: false; error: string }>;

/** Runs git or python3 in the instance (a shell path), where the shells run. */
export const execTool: Exec = (file, args, cwd, timeoutMs) =>
  new Promise((resolve) => {
    const line = host().commandLine(file, args, cwd);
    execFile(line.file, line.args, { ...(line.cwd ? { cwd: line.cwd } : {}), env: sanitizeEnv(process.env), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', killSignal: 'SIGKILL', windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, stdout: String(stdout) });
      const line = String(stderr ?? '').split('\n').find((l) => l.trim()) ?? '';
      resolve({ ok: false, error: (line.trim() || (err as Error).message).slice(0, 300) });
    });
  });

function git(exec: Exec, cwd: string, args: string[]) {
  return exec('git', args, cwd, GIT_TIMEOUT_MS);
}

/** Paths for git, relative to the instance (folders without the trailing slash). */
function specs(code: readonly string[]): string[] {
  return code.map((c) => c.replace(/\/$/, ''));
}

export type Plan =
  | { ok: true; dir: string; from: number; to: number; changes: UpgradeChange[]; dirty: string[]; fingerprint: string }
  | { ok: false; error: string };

/** What an upgrade would change, and what blocks it. Nothing is written. */
export async function planUpgrade(src: string, dir: string, exec: Exec = execTool): Promise<Plan> {
  if (!isAbsolute(dir)) return { ok: false, error: 'the folder must be an absolute path' };
  const inst = real(dir);
  if (!inst || !hfs.isDir(inst)) return { ok: false, error: 'the folder does not exist' };
  if (!isMetaFolder(inst)) return { ok: false, error: 'not a META folder (no .meta-version, no scripts/meta.py)' };
  const tpl = templateDir(src);
  const to = versionOf(local, tpl);
  const from = metaVersion(inst);
  if (to === null) return { ok: false, error: "Anubis's template has no readable version" };
  if (from === null) return { ok: false, error: '.meta-version is not a number' };
  if (from > to) return { ok: false, error: `the folder is at version ${from}, newer than this Anubis's template (${to})` };
  const top = await git(exec, inst, ['rev-parse', '--show-toplevel']);
  if (!top.ok || real(top.stdout.trim()) !== inst) return { ok: false, error: 'the folder is not the top of a git repository' };
  const { code } = readCodeManifest(src);
  const changes = codeChanges(tpl, inst, code);
  const st = await git(exec, inst, ['status', '--porcelain', '--untracked-files=all', '--', ...specs(code)]);
  if (!st.ok) return { ok: false, error: `git status: ${st.error}` };
  const dirty = st.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.slice(3));
  const head = await git(exec, inst, ['rev-parse', '--verify', '-q', 'HEAD']);
  const fp = createHash('sha256')
    .update(JSON.stringify({ from, to, head: head.ok ? head.stdout.trim() : '', changes, dirty, h: changes.map((c) => [fileHash(local, tplFile(tpl, c.path)), fileHash(shell, join(inst, c.path))]) }))
    .digest('hex');
  return { ok: true, dir: inst, from, to, changes, dirty, fingerprint: fp };
}

/** Removes empty folders left inside `rel` of the instance after removals (never `rel` itself). */
function pruneEmpty(base: string, rel: string): void {
  const go = (r: string): boolean => {
    let names: string[];
    try {
      names = hfs.list(join(base, r));
    } catch {
      return false;
    }
    let empty = true;
    for (const n of names) {
      const child = `${r}/${n}`;
      if (hfs.lstat(join(base, child))?.isDirectory() && !SKIP.has(n) && go(child)) {
        hfs.rmdir(join(base, child));
      } else empty = false;
    }
    return empty;
  };
  go(rel.replace(/\/$/, ''));
}

/** A template file (this machine) to the instance (a shell path), with its mode (best effort into WSL). */
function copyOne(from: string, to: string): void {
  hfs.mkdirp(dirname(to), 0o755);
  if (hfs.lstat(to)?.isSymbolicLink()) hfs.rm(to);
  hfs.copyIn(from, to);
  hfs.chmod(to, statSync(from).mode & 0o777);
}

export type Applied =
  | { ok: true; from: number; to: number; migrated: string[]; committed: boolean; warning: string | null }
  | { ok: false; error: string };

/**
 * Applies the plan the user saw. Refused when the plan changed (`fingerprint`) or a code path is dirty. Copies
 * the code, runs `scripts/migrate.py --from <old>` (its failure rolls the code back), and commits only the code paths
 * and a migrated `config.toml` ("meta: upgrade to <version>").
 */
export async function applyUpgrade(src: string, dir: string, fingerprint: string, exec: Exec = execTool): Promise<Applied> {
  const plan = await planUpgrade(src, dir, exec);
  if (!plan.ok) return plan;
  if (plan.fingerprint !== fingerprint) return { ok: false, error: 'the folder or the template changed since you looked: review the upgrade again' };
  if (plan.dirty.length) return { ok: false, error: `uncommitted changes in code files: ${plan.dirty.slice(0, 5).join(', ')}` };
  if (plan.from >= plan.to) return { ok: false, error: `already at version ${plan.from}` };
  const tpl = templateDir(src);
  const inst = plan.dir;
  const { code } = readCodeManifest(src);
  const added: string[] = [];
  for (const c of plan.changes) {
    if (c.op === 'remove') hfs.rm(join(inst, c.path));
    else {
      if (c.op === 'add') added.push(c.path);
      copyOne(tplFile(tpl, c.path), join(inst, c.path));
    }
  }
  for (const c of code) if (c.endsWith('/')) pruneEmpty(inst, c);
  const mig = await exec('python3', ['scripts/migrate.py', '--from', String(plan.from)], inst, MIGRATE_TIMEOUT_MS);
  if (!mig.ok) {
    for (const f of added) hfs.rm(join(inst, f));
    // one path at a time: a code path the instance never had is not in HEAD, and must not fail the others
    for (const p of specs(code)) await git(exec, inst, ['checkout', '-q', 'HEAD', '--', p]);
    return { ok: false, error: `the migration failed, the code was put back: ${mig.error}` };
  }
  const migrated = mig.stdout.split('\n').filter((l) => l.trim());
  const paths = specs(code);
  if (migrated.length && (await git(exec, inst, ['ls-files', '--error-unmatch', '--', 'config.toml'])).ok) paths.push('config.toml');
  const add = await git(exec, inst, ['add', '-A', '--', ...paths]);
  const commit = add.ok ? await git(exec, inst, ['commit', '-q', '--only', '-m', `meta: upgrade to ${plan.to}`, '--', ...paths]) : add;
  return {
    ok: true,
    from: plan.from,
    to: plan.to,
    migrated,
    committed: commit.ok,
    warning: commit.ok ? null : `copied, but not committed: ${commit.error}`,
  };
}

/**
 * The template's `config.example.toml` with the install answers filled in. Throws when a line is not found.
 * `eventsDir`: written as `[paths] events_dir` when the app's events log is not where the template looks by default
 * (a distribution with its own data folder name).
 */
export function installConfig(example: string, input: Pick<InstallInput, 'roots' | 'jiraSite' | 'capacity'>, eventsDir?: string): string {
  const set = (text: string, re: RegExp, value: string): string => {
    if (!re.test(text)) throw new Error(`config.example.toml: ${re.source} not found`);
    return text.replace(re, (_m, pre: string) => `${pre}${value}`);
  };
  let t = example;
  t = set(t, /^(jira_site\s*=\s*)""/m, JSON.stringify(input.jiraSite));
  t = set(t, /^(max_active_projects\s*=\s*)\d+/m, String(input.capacity));
  t = set(t, /^(workspace_roots\s*=\s*)\[\]/m, `[${input.roots.map((r) => JSON.stringify(r)).join(', ')}]`);
  if (eventsDir) {
    const line = `events_dir = ${JSON.stringify(eventsDir)}`;
    if (/^#?[ \t]*events_dir[ \t]*=.*$/m.test(t)) t = t.replace(/^#?[ \t]*events_dir[ \t]*=.*$/m, line);
    else t = set(t, /^(\[paths\][^\n]*\n)/m, `${line}\n`);
  }
  return t;
}

export type Installed = { ok: true; dir: string; committed: boolean; warning: string | null } | { ok: false; error: string };

/**
 * Copies the template's code into a new or empty folder (a shell path), writes `config.toml`, `git init`, and makes
 * the first commit ("meta: install from Anubis <version>"). A commit that fails (no git identity, say) leaves the
 * install in place with a warning.
 */
export async function installMeta(src: string, input: InstallInput, version: string, exec: Exec = execTool): Promise<Installed> {
  const dir = input.dir.replace(/\/+$/, '');
  if (!isAbsolute(dir) || dir === '') return { ok: false, error: 'the folder must be an absolute path' };
  if (!real(dirname(dir))) return { ok: false, error: `${dirname(dir)} does not exist` };
  if (hfs.exists(dir)) {
    if (!hfs.isDir(dir)) return { ok: false, error: `${dir} is a file` };
    if (hfs.list(dir).length > 0) return { ok: false, error: `${dir} is not empty` };
  }
  const tpl = templateDir(src);
  const { code } = readCodeManifest(src);
  let config: string;
  try {
    const ownDir = APP_DIR_NAME !== DEFAULT_DISTRIBUTION.name ? eventsDirOf(host().appDirs().state) : undefined;
    config = installConfig(readFileSync(hostJoin(tpl, 'config.example.toml'), 'utf8'), input, ownDir);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  hfs.mkdirp(dir, 0o755);
  for (const c of code) {
    const files = c.endsWith('/') ? walk(local, tpl, c) : existsSync(tplFile(tpl, c)) ? [c] : [];
    for (const f of files) copyOne(tplFile(tpl, f), join(dir, f));
  }
  hfs.writeAtomic(join(dir, 'config.toml'), config, 0o644);
  const init = await git(exec, dir, ['init', '-q']);
  if (!init.ok) return { ok: true, dir: real(dir) ?? dir, committed: false, warning: `installed, but git init failed: ${init.error}` };
  const add = await git(exec, dir, ['add', '-A', '--', '.']);
  const commit = add.ok ? await git(exec, dir, ['commit', '-q', '-m', `meta: install from ${DIST.title} ${version}`]) : add;
  return { ok: true, dir: real(dir) ?? dir, committed: commit.ok, warning: commit.ok ? null : `installed, but not committed: ${commit.error}` };
}
