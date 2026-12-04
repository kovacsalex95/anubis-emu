import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MetaBridge, PENDING_START_MS, toView } from '../../src/main/meta/bridge';
import { SnapshotSchema, KEY_RE } from '../../src/shared/meta';
import { Store } from '../../src/main/store';
import type { PtyManager } from '../../src/main/pty';
import type { WinStatus } from '../../src/shared/status';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

/** A synthetic snapshot in the shape of META's real `snapshot.py --json` output (2026-12-03). */
const SNAP = {
  generated_at: '2026-12-03T10:00:00+01:00',
  root: '/x',
  capacity: { max_active_projects: 4, active: ['PROJ-2'] },
  projects: {
    'PROJ-1': { key: 'PROJ-1', title: 'Parked thing', status: 'parked', since: '2026-11-01', priority: 0, needs_you: null, inbox_new: [], extra: 1 },
    'PROJ-2': { key: 'PROJ-2', title: 'Running epic', status: 'running', next_step: 'milestone 13', needs_you: null, inbox_new: ['a', 'b'] },
    'NOJIRA-tool': { key: 'NOJIRA-tool', title: '<img src=x onerror=alert(1)>', status: 'waiting', needs_you: 'waiting 51 days on QA', waiting_on: ['QA'] },
  },
  sessions: [
    { name: 'PROJ-2 · orch', session_id: 'x', pid: 1, status: 'busy', project: 'PROJ-2', mapped_by: 'name', needs_you: false },
    { name: 'example-d3', status: 'idle', project: null, needs_you: false },
  ],
  priorities: { date: '2026-12-03', items: [{ rank: 1, key: 'NOJIRA-tool', note: 'n' }, { rank: 2, key: 'PROJ-2' }] },
  errors: [],
};

describe('snapshot', () => {
  it('parses the real shape, drops unknown fields, orders by the prio list, joins sessions', () => {
    const v = toView(SnapshotSchema.parse(SNAP), 5);
    if (!v.ok) throw new Error('not ok');
    expect(v.projects.map((p) => p.key)).toEqual(['NOJIRA-tool', 'PROJ-2', 'PROJ-1']);
    const app2 = v.projects[1]!;
    expect(app2).toMatchObject({ status: 'running', nextStep: 'milestone 13', inboxNew: 2, rank: 2 });
    expect(app2.sessions).toEqual([{ name: 'PROJ-2 · orch', status: 'busy', needsYou: false }]);
    expect(v.projects[0]!.needsYou).toBe('waiting 51 days on QA');
    expect(v.projects[0]!.title).toBe('<img src=x onerror=alert(1)>'); // kept as text; React renders it as text
    expect(JSON.stringify(v)).not.toContain('extra');
  });
  it('cuts long strings and refuses a wrong shape', () => {
    const long = { ...SNAP, projects: { A: { key: 'A-1', title: 'x'.repeat(5000), status: 'running' } } };
    const p = SnapshotSchema.parse(long);
    expect(p.projects.A!.title.length).toBeLessThanOrEqual(201);
    expect(SnapshotSchema.safeParse({ projects: [] }).success).toBe(false);
  });
  it('keys: Jira keys and NOJIRA slugs only', () => {
    for (const k of ['PROJ-123', 'XY-9A7B', 'NOJIRA-side-tool']) expect(KEY_RE.test(k)).toBe(true);
    for (const k of ['proj-1', 'PROJ-1; rm -rf /', '../x', 'PROJ-1\n', 'NOJIRA-Bad']) expect(KEY_RE.test(k)).toBe(false);
  });
});

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-meta-')));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo');
  const metaRoot = join(devRoot, 'meta');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(metaRoot, 'scripts'), { recursive: true });
  writeFileSync(join(metaRoot, 'scripts', 'snapshot.py'), '');
  const prompts = join(metaRoot, 'projects', 'PROJ-7', 'prompts');
  mkdirSync(prompts, { recursive: true });
  const prompt = join(prompts, '2026-12-03-orchestrator.md');
  writeFileSync(prompt, 'do the thing\n');
  const store = new Store(join(dir, 'state.json'));
  store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [devRoot], metaRoot } }));
  const launched: { winId: string; spec: unknown }[] = [];
  const typed: string[] = [];
  const statuses: Record<string, WinStatus> = {};
  const revealed: string[] = [];
  const clock = { now: 1_000_000 };
  const ptys = { has: () => true, input: (_w: string, d: string) => typed.push(d) } as unknown as PtyManager;
  const bridge = new MetaBridge({
    store,
    ptys,
    launch: async (winId, spec) => (launched.push({ winId, spec }), { ok: true, sessionId: 's' }),
    statusOf: (id) => statuses[id],
    pushCards: () => {},
    runSnapshot: async () => JSON.stringify(SNAP),
    reveal: (id) => revealed.push(id),
    now: () => clock.now,
  });
  const file = (name: string, body: unknown) => {
    const f = join(prompts, name);
    writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body));
    return f;
  };
  const good = { version: 1, key: 'PROJ-7', cwd: repo, name: 'PROJ-7 · orch', promptPath: prompt, worktree: null, permissionMode: 'default', createdAt: '2026-12-03T10:00:00Z' };
  return { dir, devRoot, repo, metaRoot, prompts, prompt, store, bridge, launched, typed, statuses, revealed, clock, file, good };
}

describe('launch cards', () => {
  it('a valid launch file becomes a card that launches its spec, then is handled', async () => {
    const t = setup();
    const f = t.file('2026-12-03-orchestrator.md.launch.json', t.good);
    const cards = t.bridge.cards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ file: f, key: 'PROJ-7', name: 'PROJ-7 · orch', permissionMode: 'default' });
    expect(cards[0]!.error).toBeUndefined();
    const res = await t.bridge.launchCard('w-1', f);
    expect(res.ok).toBe(true);
    expect(t.launched[0]).toEqual({ winId: 'w-1', spec: { cwd: t.repo, name: 'PROJ-7 · orch', promptPath: t.prompt, permissionMode: 'default' } });
    expect(t.bridge.cards()).toHaveLength(0);
    expect(t.store.get().handledLaunchFiles).toEqual([f]);
  });
  it('refuses bad files with a reason, and never launches them', async () => {
    const t = setup();
    const outside = join(t.dir, 'secret.md');
    writeFileSync(outside, 'x');
    const cases: [string, unknown, RegExp][] = [
      ['a.launch.json', '{not json', /JSON/],
      ['b.launch.json', { ...t.good, permissionMode: 'bypassPermissions' }, /invalid permissionMode/],
      ['c.launch.json', { ...t.good, key: 'PROJ-8' }, /folder/],
      ['d.launch.json', { ...t.good, promptPath: outside }, /projects folder/],
      ['e.launch.json', { ...t.good, cwd: '/etc' }, /work folder/],
      ['f.launch.json', { ...t.good, name: "x'; rm -rf ~" }, /invalid name/],
      ['g.launch.json', { ...t.good, version: 2 }, /invalid version/],
    ];
    for (const [n, body] of cases) t.file(n, body);
    const cards = t.bridge.cards();
    for (const [n, , re] of cases) {
      const c = cards.find((x) => x.file.endsWith(n));
      expect(c?.error, n).toMatch(re);
      expect((await t.bridge.launchCard('w-1', c!.file)).ok).toBe(false);
    }
    expect(t.launched).toHaveLength(0);
  });
  it('dismiss hides a card; an unknown file cannot be launched or dismissed', async () => {
    const t = setup();
    const f = t.file('x.launch.json', t.good);
    t.bridge.dismissCard('/etc/passwd');
    expect(t.store.get().handledLaunchFiles).toEqual([]);
    expect(await t.bridge.launchCard('w-1', '/etc/passwd')).toEqual({ ok: false, error: 'this launch card is gone' });
    t.bridge.dismissCard(f);
    expect(t.bridge.cards()).toHaveLength(0);
  });
});

describe('snapshot source', () => {
  it('a wrong META path says so', async () => {
    const t = setup();
    t.store.update((s) => ({ ...s, settings: { ...s.settings, metaRoot: join(t.dir, 'nope') } }));
    const v = await t.bridge.snapshot(true);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/META not found/);
    expect(t.bridge.cards()).toEqual([]);
  });
});

describe('start via META', () => {
  it('types /start into the idle META session only', () => {
    const t = setup();
    const claude = { sessionId: '6f1c2b3a-1111-4222-8333-444455556666', name: 'META', lastLaunch: { cwd: t.metaRoot, name: 'META' }, startedAt: '', seen: true };
    t.store.update((s) => ({ ...s, windows: [{ id: 'w-m', tabId: 't-1', title: 'META', kind: 'claude', cwd: t.metaRoot, claude }] }));
    t.statuses['w-m'] = 'busy';
    expect(t.bridge.startViaMeta('PROJ-7')).toMatchObject({ ok: false, error: expect.stringMatching(/busy/) });
    t.statuses['w-m'] = 'idle';
    expect(t.bridge.startViaMeta('PROJ-7; rm -rf ~')).toEqual({ ok: false, error: 'not a project key' });
    expect(t.bridge.startViaMeta('PROJ-7')).toEqual({ ok: true, winId: 'w-m' });
    expect(t.typed).toEqual(['\x05\x15/start PROJ-7']);
    t.statuses['w-m'] = 'exited';
    expect(t.bridge.startViaMeta('PROJ-7')).toEqual({ ok: false, needLaunch: true, spec: { cwd: t.metaRoot, name: 'META' }, winId: 'w-m' });
  });
  it('typeMetaLine: one printable / line into the idle META only, no Enter, no queue', () => {
    const t = setup();
    expect(t.bridge.typeMetaLine('/close PROJ-7 done')).toEqual({ ok: false, error: 'META is not running' });
    const claude = { sessionId: '6f1c2b3a-1111-4222-8333-444455556666', name: 'META', lastLaunch: { cwd: t.metaRoot, name: 'META' }, startedAt: '', seen: true };
    t.store.update((s) => ({ ...s, windows: [{ id: 'w-m', tabId: 't-1', title: 'META', kind: 'claude', cwd: t.metaRoot, claude }] }));
    t.statuses['w-m'] = 'busy';
    expect(t.bridge.typeMetaLine('/close PROJ-7 done')).toMatchObject({ ok: false, error: expect.stringMatching(/busy/) });
    t.statuses['w-m'] = 'idle';
    expect(t.bridge.typeMetaLine('/close PROJ-7 done\r')).toEqual({ ok: false, error: 'not a META command' });
    expect(t.bridge.typeMetaLine('close PROJ-7')).toEqual({ ok: false, error: 'not a META command' });
    expect(t.bridge.typeMetaLine(`/${'x'.repeat(200)}`)).toEqual({ ok: false, error: 'not a META command' });
    expect(t.bridge.typeMetaLine('/close PROJ-7 done')).toEqual({ ok: true, winId: 'w-m' });
    expect(t.typed).toEqual(['\x05\x15/close PROJ-7 done']);
  });
  it('with no META running, queues /start and types it (no Enter) once the launched META is idle', () => {
    const t = setup();
    expect(t.bridge.startViaMeta('PROJ-7')).toMatchObject({ ok: false, needLaunch: true });
    expect(t.bridge.onStatuses()).toBeNull(); // no META window yet
    // The page launched META in a new window; the user pressed Enter; it is starting, then idle.
    const claude = { sessionId: '6f1c2b3a-1111-4222-8333-444455556666', name: 'META', lastLaunch: { cwd: t.metaRoot, name: 'META' }, startedAt: '', seen: true };
    t.store.update((s) => ({ ...s, windows: [{ id: 'w-m', tabId: 't-1', title: 'META', kind: 'claude', cwd: t.metaRoot, claude }] }));
    t.statuses['w-m'] = 'starting';
    expect(t.bridge.onStatuses()).toBeNull();
    expect(t.typed).toEqual([]);
    t.statuses['w-m'] = 'idle';
    expect(t.bridge.onStatuses()).toBe('w-m');
    expect(t.typed).toEqual(['\x05\x15/start PROJ-7']);
    expect(t.revealed).toEqual(['w-m']);
    expect(t.bridge.onStatuses()).toBeNull(); // typed once only
    expect(t.typed).toHaveLength(1);
  });
  it('a queued /start expires, and a shell window in META that is not the META session never gets it', () => {
    const t = setup();
    t.bridge.startViaMeta('PROJ-7');
    t.store.update((s) => ({ ...s, windows: [{ id: 'w-s', tabId: 't-1', title: 'sh', kind: 'shell', cwd: t.metaRoot }] }));
    t.statuses['w-s'] = 'idle';
    expect(t.bridge.onStatuses()).toBeNull();
    t.clock.now += PENDING_START_MS + 1;
    const claude = { sessionId: '6f1c2b3a-1111-4222-8333-444455556666', name: 'META', lastLaunch: { cwd: t.metaRoot, name: 'META' }, startedAt: '', seen: true };
    t.store.update((s) => ({ ...s, windows: [{ id: 'w-m', tabId: 't-1', title: 'META', kind: 'claude', cwd: t.metaRoot, claude }] }));
    t.statuses['w-m'] = 'idle';
    expect(t.bridge.onStatuses()).toBeNull();
    expect(t.typed).toEqual([]);
  });
});
