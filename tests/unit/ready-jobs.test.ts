import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/main/store';
import { MAX_DEPTH, ReadyJobs, docsProjects, findLaunchFiles, readWorkerJob } from '../../src/main/sessions/readyJobs';
import type { MetaView } from '../../src/shared/meta';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-ready-jobs-')));
  const dev = join(dir, 'dev');
  const repo = join(dev, 'repo');
  const docs = join(dev, 'orch', 'docs');
  mkdirSync(repo, { recursive: true });
  mkdirSync(docs, { recursive: true });
  return { dir, dev, repo, docs };
}

function writeJob(at: string, fields: Record<string, unknown> = {}, promptAt?: string): string {
  mkdirSync(at, { recursive: true });
  const prompt = promptAt ?? join(at, 'prompt.md');
  if (!promptAt) writeFileSync(prompt, 'Do the thing\n');
  const file = join(at, 'prompt.md.launch.json');
  writeFileSync(file, JSON.stringify({ version: 1, key: 'PROJ-1', name: 'PROJ-1 · w 1', promptPath: prompt, worktree: null, permissionMode: 'default', createdAt: '2026-12-03T10:00:00+01:00', ...fields }));
  return file;
}

describe('discovery', () => {
  it(`finds launch files down to depth ${MAX_DEPTH}, skips .git, node_modules and symlinked folders`, () => {
    const { docs, dir } = fixture();
    const files = ['a', 'a/b/c/d', 'a/b/c/d/e', '.git/x', 'node_modules/x', 'w/ok'].map((p) => {
      mkdirSync(join(docs, p), { recursive: true });
      const f = join(docs, p, 'p.md.launch.json');
      writeFileSync(f, '{}');
      return f;
    });
    writeFileSync(join(docs, 'top.launch.json'), '{}');
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.launch.json'), '{}');
    symlinkSync(outside, join(docs, 'link'));
    symlinkSync(join(outside, 'x.launch.json'), join(docs, 'linked.launch.json'));
    const found = findLaunchFiles(docs).files;
    expect(found).toEqual([files[0], files[1], join(docs, 'top.launch.json'), files[5]].sort());
  });
  it('stops at the file cap', () => {
    const { docs } = fixture();
    for (let i = 0; i < 12; i++) writeFileSync(join(docs, `${String(i).padStart(2, '0')}.launch.json`), '{}');
    const r = findLaunchFiles(docs, { depth: 4, files: 5, dirs: 100 });
    expect(r.files).toHaveLength(5);
    expect(r.truncated).toBe(true);
  });
  it('searches only running and waiting projects with a docs path', () => {
    const view: MetaView = {
      ok: true,
      generatedAt: null,
      fetchedAt: 0,
      errors: [],
      projects: (['running', 'waiting', 'parked', 'done'] as const).map((status, i) => ({
        key: `PROJ-${i}`,
        title: '',
        status,
        since: null,
        nextStep: null,
        needsYou: null,
        rank: null,
        waitingOn: [],
        inboxNew: 0,
        sessions: [],
        docs: i === 1 ? null : `/d/${i}`,
        orchestratorSessions: [],
        assignee: null,
        reassigned: null,
      })),
    };
    expect(docsProjects(view).map((p) => p.key)).toEqual(['PROJ-0']);
  });
});

describe('trust', () => {
  const read = (file: string, f: ReturnType<typeof fixture>, key = 'PROJ-1') => readWorkerJob(file, { key, docsReal: f.docs, orchestratorSession: null }, [f.dev], 'auto');

  it('accepts a good file, with note and after', () => {
    const f = fixture();
    const file = writeJob(join(f.docs, 'work', '13-C'), { cwd: f.repo, note: 'after 13-A commits', after: '13-A' });
    const j = read(file, f);
    expect(j.error).toBeUndefined();
    expect(j).toMatchObject({ source: 'worker', name: 'PROJ-1 · w 1', note: 'after 13-A commits', after: '13-A', permissionMode: 'default' });
  });
  it('reads the orchestrator that wrote it; refuses one of another project, or a name that is not an orchestrator', () => {
    const f = fixture();
    expect(read(writeJob(join(f.docs, 'a'), { cwd: f.repo, orchestrator: 'PROJ-1 · orch api' }), f)).toMatchObject({ orchestrator: 'PROJ-1 · orch api' });
    expect(read(writeJob(join(f.docs, 'a2'), { cwd: f.repo }), f)).toMatchObject({ orchestrator: null });
    expect(read(writeJob(join(f.docs, 'b'), { cwd: f.repo, orchestrator: 'PROJ-2 · orch' }), f).error).toContain("not one of this project's");
    expect(read(writeJob(join(f.docs, 'c'), { cwd: f.repo, orchestrator: 'PROJ-1 · w 3' }), f).error).toContain("not one of this project's");
    expect(read(writeJob(join(f.docs, 'd'), { cwd: f.repo, orchestrator: 'bad\nname' }), f).error).toBe('invalid orchestrator');
  });
  it('refuses a prompt outside docs', () => {
    const f = fixture();
    const prompt = join(f.dir, 'elsewhere.md');
    writeFileSync(prompt, 'x');
    expect(read(writeJob(join(f.docs, 'w'), { cwd: f.repo }, prompt), f).error).toBe("the prompt is not under the project's docs folder");
  });
  it('refuses a symlink escaping docs', () => {
    const f = fixture();
    const secret = join(f.dir, 'secret.md');
    writeFileSync(secret, 'x');
    mkdirSync(join(f.docs, 'w'));
    symlinkSync(secret, join(f.docs, 'w', 'prompt.md'));
    expect(read(writeJob(join(f.docs, 'w'), { cwd: f.repo }, join(f.docs, 'w', 'prompt.md')), f).error).toBe("the prompt is not under the project's docs folder");
  });
  it('refuses a wrong key, and a name without the key prefix', () => {
    const f = fixture();
    expect(read(writeJob(join(f.docs, 'a'), { cwd: f.repo, key: 'PROJ-2', name: 'PROJ-2 · w 1' }), f).error).toBe("the key is not this project's (PROJ-1)");
    expect(read(writeJob(join(f.docs, 'b'), { cwd: f.repo, name: 'other · w 1' }), f).error).toContain('does not start with');
  });
  it('refuses a cwd outside the work folders', () => {
    const f = fixture();
    const out = join(f.dir, 'not-dev');
    mkdirSync(out);
    expect(read(writeJob(join(f.docs, 'a'), { cwd: out }), f).error).toBe('the directory is not under a work folder');
  });
  it('refuses a note over 200 characters, or on two lines, and a bad after', () => {
    const f = fixture();
    expect(read(writeJob(join(f.docs, 'a'), { cwd: f.repo, note: 'x'.repeat(201) }), f).error).toBe('invalid note');
    expect(read(writeJob(join(f.docs, 'b'), { cwd: f.repo, note: 'a\nb' }), f).error).toBe('invalid note');
    expect(read(writeJob(join(f.docs, 'c'), { cwd: f.repo, after: '../x' }), f).error).toBe('invalid after');
    expect(read(writeJob(join(f.docs, 'd'), { cwd: f.repo, note: 'x'.repeat(200) }), f).error).toBeUndefined();
  });
});

describe('ReadyJobs', () => {
  it('lists worker files and META cards, launches through the launcher, keeps launched and dismissed files', async () => {
    const f = fixture();
    const store = new Store(join(f.dir, 'state.json'));
    store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [f.dev] } }));
    const a = writeJob(join(f.docs, 'a'), { cwd: f.repo, name: 'PROJ-1 · w a' });
    const b = writeJob(join(f.docs, 'b'), { cwd: f.repo, name: 'PROJ-1 · w b' });
    const view = { ok: true, generatedAt: null, fetchedAt: 0, errors: [], projects: [{ key: 'PROJ-1', status: 'running', docs: f.docs, orchestratorSessions: ['PROJ-1 · orch', 'PROJ-1 · orch api'] }] } as unknown as MetaView;
    const launch = vi.fn(async () => ({ ok: true as const, sessionId: 'x' }));
    const pushes: number[] = [];
    const jobs = new ReadyJobs({
      store,
      snapshot: async () => view,
      metaCards: () => [{ file: '/meta/p.launch.json', key: 'PROJ-1', name: 'PROJ-1 · orch', cwd: f.repo, promptPath: null, worktree: null, permissionMode: 'auto', createdAt: null }],
      metaLaunch: async () => ({ ok: true, sessionId: 'y' }),
      metaDismiss: () => {},
      launch,
      push: (l) => pushes.push(l.length),
      watch: false,
    });
    await jobs.rescan();
    expect(jobs.list().map((j) => [j.source, j.name, j.orchestratorSession])).toEqual([
      ['worker', 'PROJ-1 · w a', 'PROJ-1 · orch'],
      ['worker', 'PROJ-1 · w b', 'PROJ-1 · orch'],
      ['meta', 'PROJ-1 · orch', null],
    ]);
    expect(await jobs.launch('w1', a)).toEqual({ ok: true, sessionId: 'x' });
    expect(launch).toHaveBeenCalledWith('w1', expect.objectContaining({ cwd: f.repo, name: 'PROJ-1 · w a', promptPath: join(f.docs, 'a', 'prompt.md') }));
    jobs.dismiss(b);
    expect(jobs.list().map((j) => j.name)).toEqual(['PROJ-1 · orch']);
    expect(store.get().handledLaunchFiles).toEqual([a, b]);
    expect(await jobs.launch('w1', a)).toEqual({ ok: false, error: 'this ready job is gone' });
    expect(pushes.at(-1)).toBe(1);
  });
});

describe('shared docs folders', () => {
  it('a file under two projects goes to the one whose key it carries', async () => {
    const f = fixture();
    const store = new Store(join(f.dir, 'state.json'));
    store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [f.dev] } }));
    writeJob(join(f.docs, 'a'), { cwd: f.repo, key: 'PROJ-2', name: 'PROJ-2 · w a' });
    const proj = (key: string) => ({ key, status: 'running', docs: f.docs, orchestratorSessions: [] });
    const view = { ok: true, generatedAt: null, fetchedAt: 0, errors: [], projects: [proj('PROJ-1'), proj('PROJ-2')] } as unknown as MetaView;
    const jobs = new ReadyJobs({ store, snapshot: async () => view, metaCards: () => [], metaLaunch: async () => ({ ok: false, error: '' }), metaDismiss: () => {}, launch: async () => ({ ok: false, error: '' }), push: () => {}, watch: false });
    await jobs.rescan();
    expect(jobs.list().map((j) => [j.key, j.error])).toEqual([['PROJ-2', undefined]]);
  });
});

describe('ready jobs from the built-in projects', () => {
  it("searches an active built-in project's docsDir, also when there is no provider", async () => {
    const f = fixture();
    const store = new Store(join(f.dir, 'state.json'));
    store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [f.dev] } }));
    writeJob(join(f.docs, 'a'), { cwd: f.repo, key: 'NOJIRA-side', name: 'NOJIRA-side · w a' });
    const notConfigured = { ok: false, error: 'no META', fetchedAt: 0, notConfigured: true } as MetaView;
    const jobs = new ReadyJobs({
      store,
      snapshot: async () => notConfigured,
      metaCards: () => [],
      metaLaunch: async () => ({ ok: false, error: '' }),
      metaDismiss: () => {},
      launch: async () => ({ ok: false, error: '' }),
      push: () => {},
      extraDocs: () => [{ key: 'NOJIRA-side', docs: f.docs, orchestratorSession: 'NOJIRA-side · orch' }],
      watch: false,
    });
    await jobs.rescan();
    expect(jobs.list().map((j) => [j.key, j.name, j.orchestratorSession, j.error])).toEqual([['NOJIRA-side', 'NOJIRA-side · w a', 'NOJIRA-side · orch', undefined]]);
  });
});
