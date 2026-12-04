import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyUpgrade, execTool, installConfig, installMeta, planUpgrade, readCodeManifest, type Exec } from '../../src/main/providers/metaInstall';
import { ProviderHost } from '../../src/main/providers/host';
import { Store } from '../../src/main/store';
import type { PtyManager } from '../../src/main/pty';
import { ActionInputSchema, InstallInputSchema, ListItemSchema } from '../../src/shared/provider';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

const SRC = resolve(__dirname, '../../providers/meta');
const TPL = join(SRC, 'template');
/** The template's own version: an upgrade goes to it. */
const TV = Number(readFileSync(join(TPL, '.meta-version'), 'utf8').trim());

/** git in a known state: no user or system config (no signing), a fixed identity. */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(GIT_ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function tmp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'anubis-meta-')));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
}

const CONFIG_V1 = `# my settings
[me]
names = ["Alice"]

[paths]
dev_root = "/home/you/dev"   # where the repos are
`;
const PROJECT = 'key = "ABC-1"\ntitle = "Something"\nstatus = "running"\n';

/** An instance as it was before the template: no .meta-version, an older meta.py, a file the template dropped. */
function oldInstance(): string {
  const dir = join(tmp(), 'meta');
  cpSync(TPL, dir, { recursive: true, filter: (s) => !s.includes('__pycache__') && !s.includes('.pytest_cache') });
  rmSync(join(dir, '.meta-version'));
  rmSync(join(dir, 'anubis-provider.json'));
  writeFileSync(join(dir, 'scripts', 'meta.py'), readFileSync(join(TPL, 'scripts', 'meta.py'), 'utf8') + '\n# old local tweak\n');
  writeFileSync(join(dir, 'scripts', 'old_only.py'), 'print("gone after the upgrade")\n');
  mkdirSync(join(dir, 'scripts', 'legacy'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'legacy', 'x.py'), '# gone too\n');
  writeFileSync(join(dir, 'config.toml'), CONFIG_V1);
  mkdirSync(join(dir, 'projects', 'ABC-1'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'ABC-1', 'project.toml'), PROJECT);
  mkdirSync(join(dir, 'journal'));
  writeFileSync(join(dir, 'journal', '2026-11-01.md'), '# a day\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'old');
  return dir;
}

describe('MANIFEST.code and the install config', () => {
  it('lists code and data paths; data never overlaps code', () => {
    const m = readCodeManifest(SRC);
    expect(m.code).toContain('scripts/');
    expect(m.code).toContain('.meta-version');
    expect(m.data).toEqual(expect.arrayContaining(['projects/', 'journal/', 'inbox/', 'reports/', 'state/', 'config.toml']));
    expect(m.code.some((c) => m.data.includes(c))).toBe(false);
  });

  it('fills the Jira site, capacity and work folders into config.example.toml', () => {
    const t = installConfig(readFileSync(join(TPL, 'config.example.toml'), 'utf8'), { roots: ['/a/dev', '/b/"x"'], jiraSite: 'acme.atlassian.net', capacity: 6 });
    expect(t).toMatch(/^jira_site = "acme\.atlassian\.net"/m);
    expect(t).toMatch(/^max_active_projects = 6/m);
    expect(t).toMatch(/^workspace_roots = \["\/a\/dev", "\/b\/\\"x\\""\]/m);
    expect(() => installConfig('[me]\n', { roots: ['/a'], jiraSite: '', capacity: 4 })).toThrow(/not found/);
  });

  it('validates the install input (absolute folders, a host name, 1–20 projects)', () => {
    const ok = { dir: '/x/meta', roots: ['/x'], jiraSite: '', capacity: 4 };
    expect(InstallInputSchema.safeParse(ok).success).toBe(true);
    expect(InstallInputSchema.safeParse({ ...ok, jiraSite: 'acme.atlassian.net' }).success).toBe(true);
    expect(InstallInputSchema.safeParse({ ...ok, jiraSite: 'https://acme.atlassian.net' }).success).toBe(false);
    expect(InstallInputSchema.safeParse({ ...ok, dir: 'meta' }).success).toBe(false);
    expect(InstallInputSchema.safeParse({ ...ok, roots: [] }).success).toBe(false);
    expect(InstallInputSchema.safeParse({ ...ok, capacity: 0 }).success).toBe(false);
  });

  it('import list items keep status and source; action args take the sprint as JSON text', () => {
    expect(ListItemSchema.parse({ key: 'ABC-1', title: 't', reason: 'r', action: 'add', status: 'running', source: 'plans' })).toMatchObject({ status: 'running', source: 'plans' });
    const jira = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ key: `ABC-${i}`, title: 'x'.repeat(100) })));
    expect(ActionInputSchema.safeParse({ action: 'import', args: { jira } }).success).toBe(true);
  });
});

describe('installMeta', () => {
  it('copies the code, writes config.toml, git init and one commit; the data folders are not made up', async () => {
    const base = tmp();
    const dir = join(base, 'meta');
    const r = await installMeta(SRC, { dir, roots: [base], jiraSite: 'acme.atlassian.net', capacity: 3 }, '1.2.3');
    expect(r).toMatchObject({ ok: true, dir, committed: true, warning: null });
    for (const f of ['.meta-version', 'anubis-provider.json', 'scripts/provider.py', '.claude/settings.json', 'CLAUDE.md', '.gitignore']) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(existsSync(join(dir, 'scripts', '__pycache__'))).toBe(false);
    expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toContain(`workspace_roots = [${JSON.stringify(base)}]`);
    expect(git(dir, 'log', '--format=%s')).toBe('meta: install from Anubis 1.2.3\n');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // the provider answers on the new instance
    const snap = JSON.parse(execFileSync('python3', ['scripts/provider.py', 'snapshot'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: base } }));
    expect(snap).toMatchObject({ protocol: 1, projects: [] });
  });

  it('refuses a folder that is not empty, or whose parent is missing', async () => {
    const base = tmp();
    writeFileSync(join(base, 'x'), '');
    expect(await installMeta(SRC, { dir: base, roots: [base], jiraSite: '', capacity: 4 }, '1')).toMatchObject({ ok: false, error: expect.stringMatching(/not empty/) });
    expect(await installMeta(SRC, { dir: join(base, 'no', 'meta'), roots: [base], jiraSite: '', capacity: 4 }, '1')).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });
  });

  it('keeps the install when the commit fails, with a warning', async () => {
    const base = tmp();
    const failCommit: Exec = (file, args, cwd, t) => (file === 'git' && args[0] === 'commit' ? Promise.resolve({ ok: false, error: 'Author identity unknown' }) : execTool(file, args, cwd, t));
    const r = await installMeta(SRC, { dir: join(base, 'meta'), roots: [base], jiraSite: '', capacity: 4 }, '1', failCommit);
    expect(r).toMatchObject({ ok: true, committed: false, warning: expect.stringContaining('Author identity unknown') });
  });
});

describe('upgrade', () => {
  it('lists the code files that change, never data; the folder from before the template is version 1', async () => {
    const dir = oldInstance();
    const p = await planUpgrade(SRC, dir);
    if (!p.ok) throw new Error(p.error);
    expect(p).toMatchObject({ from: 1, to: TV, dirty: [] });
    expect(p.changes).toEqual(
      expect.arrayContaining([
        { path: 'scripts/meta.py', op: 'change' },
        { path: 'scripts/old_only.py', op: 'remove' },
        { path: 'scripts/legacy/x.py', op: 'remove' },
        { path: '.meta-version', op: 'add' },
        { path: 'anubis-provider.json', op: 'add' },
      ]),
    );
    expect(p.changes.some((c) => /^(projects|journal|inbox|reports|state)\/|^config\.toml$/.test(c.path))).toBe(false);
  });

  it('refuses while a code file has uncommitted changes', async () => {
    const dir = oldInstance();
    writeFileSync(join(dir, 'scripts', 'registry.py'), '# edited\n');
    writeFileSync(join(dir, 'scripts', 'new_untracked.py'), '\n');
    writeFileSync(join(dir, 'projects', 'ABC-1', 'notes.md'), 'data may be dirty\n');
    const p = await planUpgrade(SRC, dir);
    if (!p.ok) throw new Error(p.error);
    expect(p.dirty.sort()).toEqual(['scripts/new_untracked.py', 'scripts/registry.py']);
    expect(await applyUpgrade(SRC, dir, p.fingerprint)).toMatchObject({ ok: false, error: expect.stringMatching(/uncommitted/) });
  });

  it('copies the code, migrates dev_root, commits only code and config.toml; data and caches untouched', async () => {
    const dir = oldInstance();
    mkdirSync(join(dir, 'scripts', '__pycache__'));
    writeFileSync(join(dir, 'scripts', '__pycache__', 'x.pyc'), 'cache');
    writeFileSync(join(dir, 'projects', 'ABC-1', 'notes.md'), 'uncommitted data stays uncommitted\n');
    const p = await planUpgrade(SRC, dir);
    if (!p.ok) throw new Error(p.error);
    expect(await applyUpgrade(SRC, dir, 'f'.repeat(64))).toMatchObject({ ok: false, error: expect.stringMatching(/changed since/) });
    const r = await applyUpgrade(SRC, dir, p.fingerprint);
    expect(r).toMatchObject({ ok: true, from: 1, to: TV, committed: true, warning: null });
    if (!r.ok) return;
    expect(r.migrated.join('\n')).toMatch(/dev_root → workspace_roots/);
    // the code is the template's now
    const again = await planUpgrade(SRC, dir);
    expect(again).toMatchObject({ ok: true, from: TV, to: TV, changes: [], dirty: [] });
    expect(existsSync(join(dir, 'scripts', 'legacy'))).toBe(false);
    expect(existsSync(join(dir, 'scripts', '__pycache__', 'x.pyc'))).toBe(true);
    // data: unchanged; config.toml: only the migrated line
    expect(readFileSync(join(dir, 'projects', 'ABC-1', 'project.toml'), 'utf8')).toBe(PROJECT);
    expect(git(dir, 'diff', '--stat', 'HEAD~1', 'HEAD', '--', 'projects', 'journal', 'inbox', 'reports', 'state')).toBe('');
    const cfgDiff = git(dir, 'diff', '-U0', 'HEAD~1', 'HEAD', '--', 'config.toml');
    expect(cfgDiff).toContain('-dev_root = "/home/you/dev"   # where the repos are');
    expect(cfgDiff).toContain('+workspace_roots = ["/home/you/dev"]   # where the repos are');
    expect(cfgDiff.split('\n').filter((l) => /^[+-][^+-]/.test(l))).toHaveLength(2);
    expect(git(dir, 'log', '-1', '--format=%s')).toBe(`meta: upgrade to ${TV}\n`);
    expect(git(dir, 'status', '--porcelain')).toBe('?? projects/ABC-1/notes.md\n');
  });

  it('a failed migration puts the code back', async () => {
    const dir = oldInstance();
    const p = await planUpgrade(SRC, dir);
    if (!p.ok) throw new Error(p.error);
    const failPython: Exec = (file, args, cwd, t) => (file === 'python3' ? Promise.resolve({ ok: false, error: 'boom' }) : execTool(file, args, cwd, t));
    expect(await applyUpgrade(SRC, dir, p.fingerprint, failPython)).toMatchObject({ ok: false, error: expect.stringMatching(/put back: boom/) });
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(dir, 'scripts', 'old_only.py'))).toBe(true);
    expect(existsSync(join(dir, '.meta-version'))).toBe(false);
  });

  it('refuses what is not a META folder or not a git repository', async () => {
    expect(await planUpgrade(SRC, tmp())).toMatchObject({ ok: false, error: expect.stringMatching(/not a META folder/) });
    const dir = oldInstance();
    rmSync(join(dir, '.git'), { recursive: true });
    expect(await planUpgrade(SRC, dir)).toMatchObject({ ok: false, error: expect.stringMatching(/git repository/) });
  });
});

describe('the host: install registers META, upgrade re-trusts', () => {
  it('install makes a trusted, active provider; an older .meta-version shows "upgrade available"; the upgrade trusts it again', async () => {
    const base = tmp();
    const store = new Store(join(base, 'state.json'));
    store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [base] } }));
    const host = new ProviderHost({ store, ptys: {} as PtyManager, statusOf: () => undefined, launch: async () => ({ ok: true, sessionId: 'x' }), metaSrc: SRC, appVersion: '0.1.0' });
    const r = await host.metaInstall({ dir: join(base, 'meta'), roots: [base], jiraSite: '', capacity: 4 });
    if (!r.ok) throw new Error(r.error);
    const [info] = host.list();
    expect(info).toMatchObject({ id: r.id, name: 'META', active: true, state: 'ok', upgrade: null });
    // pretend the instance is older, and its provider.py was changed (paused)
    const dir = r.dir;
    writeFileSync(join(dir, '.meta-version'), '1\n');
    writeFileSync(join(dir, 'scripts', 'provider.py'), readFileSync(join(dir, 'scripts', 'provider.py'), 'utf8') + '\n# x\n');
    git(dir, 'commit', '-q', '-am', 'older');
    expect(host.list()[0]).toMatchObject({ state: 'paused', upgrade: { from: 1, to: TV } });
    const p = await host.metaPlan(dir);
    if (!p.ok) throw new Error(p.error);
    expect(p.providerId).toBe(r.id);
    expect(await host.metaUpgrade(dir, p.fingerprint)).toMatchObject({ ok: true, providerId: r.id });
    expect(host.list()[0]).toMatchObject({ state: 'ok', upgrade: null, active: true });
  });
});
