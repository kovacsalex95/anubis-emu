import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ProviderHost, providerId, toProviderView } from '../../src/main/providers/host';
import { PlannerQueue, SUBMIT_GRACE_MS } from '../../src/main/providers/planner';
import { runCommand } from '../../src/main/providers/run';
import { check, preview, readManifest } from '../../src/main/providers/trust';
import { Store } from '../../src/main/store';
import type { PtyManager } from '../../src/main/pty';
import { ActionResultSchema, ManifestSchema, lineAllowed } from '../../src/shared/provider';
import { SettingsSchema } from '../../src/shared/state';
import type { WinStatus } from '../../src/shared/status';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

const FIXTURE = resolve(__dirname, '../fixtures/provider');

function tmp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'anubis-providers-')));
}

/** A copy of the fixture provider in a temp folder, with a store whose one work folder is that temp folder. */
function setup(mode = 'ok') {
  const dir = tmp();
  const prov = join(dir, 'provider');
  cpSync(FIXTURE, prov, { recursive: true });
  writeFileSync(join(prov, 'mode'), mode);
  const store = new Store(join(dir, 'state.json'));
  store.update((s) => ({ ...s, settings: { ...s.settings, workspaceRoots: [dir] } }));
  const typed: { winId: string; data: string }[] = [];
  const statuses: Record<string, WinStatus> = {};
  const ptys = { has: () => true, input: (winId: string, data: string) => typed.push({ winId, data }) } as unknown as PtyManager;
  const launches: { winId: string; spec: unknown; opts: unknown }[] = [];
  const sent: { channel: string; payload: unknown }[] = [];
  const host = new ProviderHost({
    store,
    ptys,
    statusOf: (id) => statuses[id],
    launch: async (winId, spec, opts) => {
      launches.push({ winId, spec, opts });
      return { ok: true, sessionId: 'x' };
    },
    send: (channel, payload) => sent.push({ channel, payload }),
  });
  const trust = () => {
    const p = host.preview(prov);
    if (!p.ok) throw new Error(p.error);
    const r = host.trust(prov, p.fingerprint);
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };
  return { dir, prov, store, host, typed, statuses, launches, sent, trust };
}

/** A planner window in the store: named, in the provider folder. */
function addPlannerWindow(store: Store, cwd: string, id = 'w1'): void {
  store.update((s) => ({
    ...s,
    tabs: [{ id: 't1', title: 'Fixture', color: 'purple' }],
    windows: [
      {
        id,
        tabId: 't1',
        title: 'Fixture planner',
        kind: 'claude',
        cwd,
        claude: { sessionId: '11111111-2222-4333-8444-555555555555', name: 'Fixture planner', lastLaunch: { cwd, name: 'Fixture planner' }, startedAt: 'x' },
      },
    ],
  }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('manifest', () => {
  it('parses the fixture, drops unknown capabilities, keeps the patterns', () => {
    const m = readManifest(FIXTURE);
    if (!m.ok) throw new Error(m.error);
    expect(m.manifest.name).toBe('Fixture');
    expect(m.manifest.capabilities).toEqual(['projects', 'start', 'continue', 'done', 'park', 'next']);
    expect(m.manifest.planner?.typePatterns).toHaveLength(3);
  });

  it('refuses unanchored patterns, `..` in argv, string commands and a bad protocol', () => {
    const base = JSON.parse(readFileSync(join(FIXTURE, 'anubis-provider.json'), 'utf8'));
    expect(ManifestSchema.safeParse({ ...base, planner: { ...base.planner, typePatterns: ['/start .*'] } }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, planner: { ...base.planner, typePatterns: ['^(unclosed$'] } }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, commands: { ...base.commands, action: ['python3', '../evil.py'] } }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, commands: { ...base.commands, action: 'python3 x.py' } }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, protocol: 2 }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, planner: { ...base.planner, cwd: '../up' } }).success).toBe(false);
  });

  it('a command file that is a symlink out of the folder is refused', () => {
    const { prov } = setup();
    const outside = join(prov, '..', 'outside.py');
    writeFileSync(outside, 'print(1)');
    symlinkSync(outside, join(prov, 'scripts', 'link.py'));
    const m = JSON.parse(readFileSync(join(prov, 'anubis-provider.json'), 'utf8'));
    m.commands.action = ['python3', 'scripts/link.py'];
    writeFileSync(join(prov, 'anubis-provider.json'), JSON.stringify(m));
    const p = preview(prov, undefined);
    expect(p.ok).toBe(false);
  });
});

describe('typePatterns', () => {
  const pats = ['^/start [A-Z][A-Z0-9]{0,15}-[0-9A-Z]{1,20}$', '^/next$'];
  it('only whole lines that match one pattern', () => {
    expect(lineAllowed('/start ABC-123', pats)).toBe(true);
    expect(lineAllowed('/next', pats)).toBe(true);
    expect(lineAllowed('/next ', pats)).toBe(false);
    expect(lineAllowed('/start ABC-1; rm -rf ~', pats)).toBe(false);
    expect(lineAllowed('/start ABC-1\n/next', pats)).toBe(false);
    expect(lineAllowed('/start ABC-1\r', pats)).toBe(false);
    expect(lineAllowed('/next', [])).toBe(false);
  });
});

describe('protocol', () => {
  it('result kinds parse; an unknown kind does not', () => {
    expect(ActionResultSchema.parse({ kind: 'done', message: 'ok' })).toEqual({ kind: 'done', message: 'ok', refresh: true });
    expect(ActionResultSchema.safeParse({ kind: 'type', line: '/next' }).success).toBe(true);
    expect(ActionResultSchema.safeParse({ kind: 'launch', launchFile: 'relative' }).success).toBe(false);
    expect(ActionResultSchema.safeParse({ kind: 'shell', cmd: 'x' }).success).toBe(false);
  });

  it('a snapshot keeps good projects, drops bad ones with an error, orders by priority', () => {
    const v = toProviderView(
      {
        protocol: 1,
        statuses: ['ready', 'running'],
        projects: [
          { key: 'FIX-2', title: 'b', status: 'running', priority: 2 },
          { key: 'FIX-1', title: 'a', status: 'ready', priority: 1, canStart: 'warn', canStartReasons: ['busy'] },
          { key: 'not a key', status: 'ready' },
        ],
      },
      { id: 'fixture', name: 'Fixture', capabilities: ['projects'] },
      1,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.projects.map((p) => p.key)).toEqual(['FIX-1', 'FIX-2']);
    expect(v.projects[0]).toMatchObject({ canStart: 'warn', canStartReasons: ['busy'] });
    expect(v.errors).toHaveLength(1);
    expect(v.provider).toEqual({ id: 'fixture', name: 'Fixture', capabilities: ['projects'], statuses: ['ready', 'running'] });
    expect(toProviderView({ protocol: 2, projects: [] }, { id: 'x', name: 'X', capabilities: [] }, 1).ok).toBe(false);
  });

  it('ids are slugs, unique', () => {
    expect(providerId('META', new Set())).toBe('meta');
    expect(providerId('META', new Set(['meta']))).toBe('meta-2');
    expect(providerId('!!!', new Set())).toBe('provider');
  });

  it('settings keep providers; a bad list falls back to none', () => {
    const s = SettingsSchema.parse({ providers: [{ id: 'x', dir: '/a', name: 'X', hashes: {}, trustedAt: 't' }], activeProvider: 'x' });
    expect(s.providers[0]!.autoSubmit).toBe(true);
    expect(SettingsSchema.parse({ providers: 'nope', activeProvider: 3 })).toMatchObject({ providers: [], activeProvider: '' });
  });
});

describe('runner limits', () => {
  it('a timeout', async () => {
    const { prov } = setup('sleep');
    const r = await runCommand(['python3', 'scripts/provider.py', 'snapshot'], prov, { timeoutMs: 500 });
    expect(r).toEqual({ ok: false, error: 'timed out after 1 s' });
  });

  it('oversized output', async () => {
    const { prov } = setup('big');
    const r = await runCommand(['python3', 'scripts/provider.py', 'snapshot'], prov, { timeoutMs: 10_000 });
    expect(r).toEqual({ ok: false, error: 'output over 2 MB' });
  });

  it("a failure gives stderr's first line; a missing program says so", async () => {
    const { prov } = setup('fail');
    expect(await runCommand(['python3', 'scripts/provider.py', 'snapshot'], prov, { timeoutMs: 10_000 })).toEqual({ ok: false, error: 'fixture failed on purpose' });
    expect(await runCommand(['no-such-program-xyz'], prov, { timeoutMs: 1000 })).toEqual({ ok: false, error: 'no-such-program-xyz was not found' });
  });

  it('the env is sanitised (no ANUBIS_ / ELECTRON_ variables reach the provider)', async () => {
    const { prov } = setup();
    process.env.ANUBIS_SECRET_TEST = 'x';
    try {
      const r = await runCommand(['python3', '-c', 'import os,json;print(json.dumps(sorted(k for k in os.environ if k.startswith(("ANUBIS_","ELECTRON_")))))'], prov, { timeoutMs: 5000 });
      expect(r).toEqual({ ok: true, stdout: '[]\n' });
    } finally {
      delete process.env.ANUBIS_SECRET_TEST;
    }
  });
});

describe('trust', () => {
  it('nothing runs until trusted; a stale preview is refused', async () => {
    const { prov, host, store } = setup();
    expect(await host.snapshot(true)).toMatchObject({ ok: false, notConfigured: true });
    expect(await host.action({ action: 'start', key: 'FIX-1' })).toEqual({ ok: false, error: 'no active provider' });
    const p = host.preview(prov);
    if (!p.ok) throw new Error(p.error);
    expect(p.files.map((f) => f.path)).toEqual(['anubis-provider.json', 'scripts/provider.py']);
    expect(p.changed).toBeNull();
    // Changed between the preview and the click: refused.
    appendFileSync(join(prov, 'scripts', 'provider.py'), '\n# edit\n');
    expect(host.trust(prov, p.fingerprint)).toMatchObject({ ok: false });
    expect(store.get().settings.providers).toEqual([]);
    expect(host.trust(prov, 'f'.repeat(64))).toMatchObject({ ok: false });
    const again = host.preview(prov);
    if (!again.ok) throw new Error(again.error);
    expect(host.trust(prov, again.fingerprint)).toEqual({ ok: true, id: 'fixture' });
    expect(store.get().settings.activeProvider).toBe('fixture');
    const v = await host.snapshot(true);
    if (!v.ok) throw new Error(v.error);
    expect(v.projects.map((x) => x.key)).toEqual(['FIX-1', 'NOJIRA-fixture-run', 'FIX-2']);
    expect(v.errors).toHaveLength(1);
  });

  it('paused after a change to a command file or the manifest; review and trust again resumes', async () => {
    const { prov, host, trust, store } = setup();
    trust();
    expect(host.list()[0]).toMatchObject({ state: 'ok', active: true });
    appendFileSync(join(prov, 'scripts', 'provider.py'), '\n# changed\n');
    expect(host.list()[0]).toMatchObject({ state: 'paused', changed: ['scripts/provider.py'] });
    expect(check(store.get().settings.providers[0]!)).toMatchObject({ state: 'paused' });
    expect(await host.snapshot(true)).toMatchObject({ ok: false, error: expect.stringContaining('changed since you trusted it') });
    expect(await host.action({ action: 'done', key: 'FIX-1' })).toMatchObject({ ok: false, error: expect.stringContaining('changed since you trusted it') });
    // The mode file is not a command file: changing it does not pause.
    const p = host.preview(prov);
    if (!p.ok) throw new Error(p.error);
    expect(p.changed).toEqual(['scripts/provider.py']);
    trust();
    expect(host.list()[0]!.state).toBe('ok');
    writeFileSync(join(prov, 'mode'), 'ok');
    expect(host.list()[0]!.state).toBe('ok');
    const m = JSON.parse(readFileSync(join(prov, 'anubis-provider.json'), 'utf8'));
    m.planner.typePatterns.push('^.*$');
    writeFileSync(join(prov, 'anubis-provider.json'), JSON.stringify(m));
    expect(host.list()[0]).toMatchObject({ state: 'paused', changed: ['anubis-provider.json'] });
  });

  it('remove forgets it and leaves the folder', async () => {
    const { prov, host, trust, store } = setup();
    const id = trust();
    expect(host.remove(id)).toEqual({ ok: true });
    expect(store.get().settings).toMatchObject({ providers: [], activeProvider: '' });
    expect(readManifest(prov).ok).toBe(true);
  });
});

describe('actions', () => {
  it('a type line outside the patterns is refused, and nothing is typed', async () => {
    const { host, trust, typed, store, prov, statuses } = setup('badline');
    trust();
    addPlannerWindow(store, prov);
    statuses.w1 = 'idle';
    const r = await host.action({ action: 'start', key: 'FIX-1' });
    expect(r).toEqual({ ok: false, error: expect.stringContaining('outside its declared patterns') });
    expect(typed).toEqual([]);
  });

  it('done, list, error, capability check; the provider gets the input on stdin', async () => {
    const { host, trust, prov } = setup();
    trust();
    expect(await host.action({ action: 'done', key: 'FIX-1' })).toEqual({ ok: true, kind: 'done', message: 'FIX-1: done' });
    expect(await host.action({ action: 'next' })).toMatchObject({ ok: true, kind: 'list', items: [{ key: 'FIX-1', action: 'start' }] });
    expect(await host.action({ action: 'archive', key: 'FIX-1' })).toEqual({ ok: false, error: 'Fixture cannot archive' });
    const log = readFileSync(join(prov, 'actions.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toEqual([{ action: 'done', key: 'FIX-1' }, { action: 'next' }]);
  });

  it('a provider failure is "provider error" with its first stderr line', async () => {
    const { host, trust, prov } = setup();
    trust();
    writeFileSync(join(prov, 'mode'), 'fail');
    expect(await host.action({ action: 'done', key: 'FIX-1' })).toEqual({ ok: false, error: 'provider error: fixture failed on purpose' });
    expect(await host.snapshot(true)).toMatchObject({ ok: false, error: 'provider error: fixture failed on purpose' });
  });

  it('type with no planner window asks the page to open one; the planner launch is in the provider folder, submitted', async () => {
    const { host, trust, prov, launches } = setup();
    trust();
    const r = await host.action({ action: 'start', key: 'FIX-1' });
    expect(r).toEqual({ ok: true, kind: 'type', line: '/start FIX-1', planner: 'open', providerName: 'Fixture' });
    // A second action while it opens is queued, not a second window.
    expect(await host.action({ action: 'continue', key: 'NOJIRA-fixture-run' })).toMatchObject({ planner: 'queued' });
    expect(host.planner.length).toBe(2);
    expect(host.plannerSpec()).toEqual({ ok: true, cwd: prov, name: 'Fixture planner', providerName: 'Fixture' });
    expect(await host.launchPlanner('w9')).toEqual({ ok: true, sessionId: 'x' });
    expect(launches[0]).toMatchObject({ winId: 'w9', spec: { cwd: prov, name: 'Fixture planner' }, opts: { extraRoots: [prov], submit: true } });
  });
});

describe('planner queue', () => {
  it('a start with an orchestrator label types `/start <KEY> <label>`; a label outside the patterns is refused', async () => {
    const { host, trust, prov, store, statuses, typed } = setup();
    trust();
    addPlannerWindow(store, prov);
    statuses.w1 = 'idle';
    expect(await host.action({ action: 'start', key: 'FIX-1', args: { label: 'api' } })).toMatchObject({ ok: true, kind: 'type', line: '/start FIX-1 api', planner: 'typed' });
    expect(typed[0]).toEqual({ winId: 'w1', data: '\x15/start FIX-1 api' });
    // The fixture's patterns allow no label after a NOJIRA key: nothing more is typed.
    expect(await host.action({ action: 'start', key: 'NOJIRA-fixture-run', args: { label: 'api' } })).toMatchObject({ ok: false, error: expect.stringContaining('outside its declared patterns') });
    expect(typed).toHaveLength(1);
  });

  it('types only into the idle planner, one line at a time, Enter when autoSubmit', async () => {
    vi.useFakeTimers();
    const { host, trust, prov, store, statuses, typed } = setup();
    trust();
    addPlannerWindow(store, prov);
    statuses.w1 = 'starting';
    expect(await host.action({ action: 'start', key: 'FIX-1' })).toMatchObject({ planner: 'queued', winId: 'w1' });
    expect(await host.action({ action: 'continue', key: 'NOJIRA-fixture-run' })).toMatchObject({ planner: 'queued' });
    expect(typed).toEqual([]);
    statuses.w1 = 'idle';
    host.onStatuses();
    expect(typed).toEqual([{ winId: 'w1', data: '\x15/start FIX-1' }]);
    vi.advanceTimersByTime(300);
    expect(typed.at(-1)).toEqual({ winId: 'w1', data: '\r' });
    // Still idle (the turn has not shown as busy yet): the second line waits.
    host.onStatuses();
    expect(typed).toHaveLength(2);
    statuses.w1 = 'busy';
    host.onStatuses();
    statuses.w1 = 'idle';
    host.onStatuses();
    expect(typed.at(-1)).toEqual({ winId: 'w1', data: '\x15/start NOJIRA-fixture-run' });
    expect(host.planner.length).toBe(0);
  });

  it('autoSubmit off: no Enter, and the next line waits until the user submits', async () => {
    vi.useFakeTimers();
    const { host, trust, prov, store, statuses, typed } = setup();
    const id = trust();
    host.setAutoSubmit(id, false);
    addPlannerWindow(store, prov);
    statuses.w1 = 'idle';
    expect(await host.action({ action: 'start', key: 'FIX-1' })).toMatchObject({ planner: 'typed', winId: 'w1' });
    expect(await host.action({ action: 'start', key: 'FIX-1' })).toMatchObject({ planner: 'queued' });
    vi.advanceTimersByTime(SUBMIT_GRACE_MS + 1000);
    host.onStatuses();
    expect(typed).toEqual([{ winId: 'w1', data: '\x15/start FIX-1' }]);
  });

  it('a window with the name in another folder is not the planner', async () => {
    const { host, trust, store, statuses, typed, dir } = setup();
    trust();
    const other = join(dir, 'elsewhere');
    mkdirSync(other);
    addPlannerWindow(store, other);
    statuses.w1 = 'idle';
    expect(await host.action({ action: 'start', key: 'FIX-1' })).toMatchObject({ planner: 'open' });
    expect(typed).toEqual([]);
  });

  it('lines expire; the queue is capped', () => {
    let now = 0;
    const q = new PlannerQueue({
      store: { get: () => ({ windows: [] }) } as unknown as Store,
      ptys: { has: () => false, input: () => {} } as unknown as PtyManager,
      statusOf: () => undefined,
      target: () => ({ providerId: 'p', name: 'P', sessionName: 'P', cwd: '/', autoSubmit: true }),
      now: () => now,
    });
    expect(q.enqueue('/next')).toEqual({ planner: 'open' });
    for (let i = 0; i < 19; i++) q.enqueue('/next');
    expect(q.enqueue('/next')).toEqual({ error: 'the planner queue is full' });
    now = 11 * 60_000;
    q.onStatuses();
    expect(q.length).toBe(0);
  });
});
