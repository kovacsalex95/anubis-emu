import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { descendantsNamed, hasAncestor, processTable, readStat, type ProcStat } from '../../src/main/proc';
import { parseAgents } from '../../src/main/status/agents';
import { computeStatus, needsYou, type StatusInput } from '../../src/main/status/compute';
import { EventsTailer, eventsFile, type HookEvent } from '../../src/main/status/events';
import type { Win } from '../../src/shared/state';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const SID = '6f1c2b0e-1111-4222-8333-944455556666';
const SID2 = '7a2d3c1f-2222-4333-8444-a55566667777';

describe('/proc parsing', () => {
  it('reads comm with spaces and parentheses, and the ppid after it', () => {
    const root = mkdtempSync(join(tmpdir(), 'proc-'));
    mkdirSync(join(root, '42'));
    writeFileSync(join(root, '42', 'stat'), '42 (we ird) (name)) S 7 42 42 0 -1 4194560 0 0');
    expect(readStat(42, root)).toEqual({ pid: 42, comm: 'we ird) (name)', ppid: 7, pgid: 42, tpgid: -1 });
    writeFileSync(join(root, '42', 'stat'), '42 (bash) S 7 42 42 34816 42 4194560 0 0');
    expect(readStat(42, root)).toMatchObject({ pgid: 42, tpgid: 42 });
    expect(readStat(43, root)).toBeNull();
  });
  it('walks ancestry and finds named descendants', () => {
    const t = new Map<number, ProcStat>([
      [100, { pid: 100, comm: 'bash', ppid: 1 }],
      [200, { pid: 200, comm: 'node', ppid: 100 }],
      [300, { pid: 300, comm: 'claude', ppid: 200 }],
      [400, { pid: 400, comm: 'claude', ppid: 1 }],
    ]);
    expect(hasAncestor(300, 100, t)).toBe(true);
    expect(hasAncestor(400, 100, t)).toBe(false);
    expect(hasAncestor(100, 100, t)).toBe(false);
    expect(descendantsNamed(100, 'claude', t)).toEqual([300]);
  });
  it('sees this test process on the real /proc', () => {
    const t = processTable();
    expect(t.get(process.pid)?.ppid).toBe(process.ppid);
  });
});

describe('agents --json parsing', () => {
  it('keeps only the used fields and skips bad entries', () => {
    const out = parseAgents(JSON.stringify([
      { pid: 1, sessionId: SID, status: 'idle', name: 'x', cwd: '/a', kind: 'interactive', secret: 'drop me' },
      { pid: 'nope', sessionId: SID, status: 'idle' },
      'garbage',
    ]));
    expect(out).toEqual([{ pid: 1, sessionId: SID, status: 'idle', name: 'x', cwd: '/a' }]);
  });
  it('returns null on a non-array or non-JSON', () => {
    expect(parseAgents('{"a":1}')).toBeNull();
    expect(parseAgents('not json')).toBeNull();
  });
});

describe('EventsTailer', () => {
  const base = mkdtempSync(join(tmpdir(), 'anubis-state-'));
  const dir = join(base, 'events');
  let now = new Date(2026, 11, 31, 23, 59);
  const tailer = new EventsTailer(() => dir, () => now);
  const line = (e: Partial<HookEvent> & { extra?: string }) =>
    JSON.stringify({ ts: '2026-12-31T23:59:00+01:00', event: 'Stop', session_id: SID, notification_type: null, excerpt: 'x', ...e }) + '\n';

  it('reports unavailable while the events folder does not exist', async () => {
    expect(await tailer.poll()).toBe(false);
    expect(tailer.available).toBe(false);
  });
  it('reads whole lines, keeps a partial one until its newline, skips malformed lines, drops extra fields', async () => {
    mkdirSync(dir);
    const f = eventsFile(dir, now);
    writeFileSync(f, line({ event: 'SessionStart' }) + '{broken\n' + line({ event: 'Stop', extra: 'drop' }).slice(0, 20));
    expect(await tailer.poll()).toBe(true);
    expect(tailer.available).toBe(true);
    expect(tailer.last.get(SID)?.event).toBe('SessionStart');
    expect(tailer.stopped.has(SID)).toBe(false);
    appendFileSync(f, line({ event: 'Stop', extra: 'drop' }).slice(20));
    expect(await tailer.poll()).toBe(true);
    expect(tailer.last.get(SID)).toEqual({ ts: '2026-12-31T23:59:00+01:00', event: 'Stop', session_id: SID, notification_type: null });
  });
  it('starts over when the file is replaced or truncated', async () => {
    const f = eventsFile(dir, now);
    rmSync(f);
    writeFileSync(f, line({ event: 'Notification', notification_type: 'permission_prompt' }));
    await tailer.poll();
    expect(tailer.last.get(SID)?.event).toBe('Notification');
    expect(tailer.stopped.has(SID)).toBe(true); // the earlier Stop is remembered
  });
  it('switches to the new month’s file and keeps what it knew while that file is missing', async () => {
    now = new Date(2027, 0, 1, 0, 1);
    expect(await tailer.poll()).toBe(false);
    expect(tailer.available).toBe(true);
    expect(tailer.last.get(SID)?.event).toBe('Notification');
    writeFileSync(eventsFile(dir, now), line({ session_id: SID2, event: 'SessionStart' }));
    expect(await tailer.poll()).toBe(true);
    expect(eventsFile(dir, now)).toMatch(/events-2027-01\.jsonl$/);
    expect(tailer.last.get(SID2)?.event).toBe('SessionStart');
  });
});

describe('computeStatus', () => {
  const shellWin: Win = { id: 'w-1', tabId: 't-1', title: 'x', kind: 'shell', cwd: '/a' };
  const claudeWin: Win = {
    ...shellWin,
    kind: 'claude',
    claude: { sessionId: SID, name: 'x', lastLaunch: { cwd: '/a', name: 'x' }, startedAt: 'x', seen: true },
  };
  const table = new Map<number, ProcStat>([
    [10, { pid: 10, comm: 'bash', ppid: 1 }],
    [11, { pid: 11, comm: 'claude', ppid: 10 }],
    [20, { pid: 20, comm: 'bash', ppid: 1 }],
  ]);
  const base: StatusInput = { win: claudeWin, shellPid: 10, table, agents: [], lastEvent: () => undefined, typedAt: undefined, now: 100_000 };
  const ev = (event: string, notification_type: string | null = null): HookEvent => ({ ts: 'x', event, session_id: SID, notification_type });

  it.each<[string, Partial<StatusInput>, string]>([
    ['a plain shell', { win: shellWin, shellPid: 20 }, 'shell'],
    ['typed, no claude yet (<5 s)', { win: shellWin, shellPid: 20, typedAt: 97_000 }, 'starting'],
    ['typed 6 s ago, Enter never pressed', { win: { ...claudeWin, claude: { ...claudeWin.claude!, seen: false } }, shellPid: 20, typedAt: 94_000 }, 'shell'],
    ['claude running, not yet in agents', { agents: [] }, 'starting'],
    ['busy', { agents: [{ pid: 11, sessionId: SID, status: 'busy' }] }, 'busy'],
    ['idle', { agents: [{ pid: 11, sessionId: SID, status: 'idle' }] }, 'idle'],
    ['agents says waiting (a permission prompt), no events', { agents: [{ pid: 11, sessionId: SID, status: 'waiting' }] }, 'needs-you'],
    ['an unknown agents status', { agents: [{ pid: 11, sessionId: SID, status: 'thinking-hard' }] }, 'unknown'],
    ['agents failed, claude running', { agents: null }, 'unknown'],
    ['permission prompt', { agents: [{ pid: 11, sessionId: SID, status: 'idle' }], lastEvent: () => ev('Notification', 'permission_prompt') }, 'needs-you'],
    ['idle prompt', { agents: [{ pid: 11, sessionId: SID, status: 'idle' }], lastEvent: () => ev('Notification', 'idle_prompt') }, 'needs-you'],
    ['other notification', { agents: [{ pid: 11, sessionId: SID, status: 'idle' }], lastEvent: () => ev('Notification', 'auth_success') }, 'idle'],
    ['a newer Stop after the prompt', { agents: [{ pid: 11, sessionId: SID, status: 'idle' }], lastEvent: () => ev('Stop') }, 'idle'],
    ['busy clears needs-you', { agents: [{ pid: 11, sessionId: SID, status: 'busy' }], lastEvent: () => ev('Notification', 'permission_prompt') }, 'busy'],
    ['claude gone after it ran', { shellPid: 20 }, 'exited'],
    ['the shell itself is gone', { shellPid: undefined }, 'exited'],
    ['an agent of another shell is not ours', { win: shellWin, shellPid: 20, agents: [{ pid: 11, sessionId: SID, status: 'busy' }] }, 'shell'],
  ])('%s → %s', (_l, patch, want) => {
    expect(computeStatus({ ...base, ...patch }).status).toBe(want);
  });
  it('needsYou matches META’s rule', () => {
    expect(needsYou(undefined, 'idle')).toBe(false);
    expect(needsYou(ev('Notification', 'idle_prompt'), undefined)).toBe(true);
  });
});

describe('StatusEngine session follow (/clear)', async () => {
  const { StatusEngine } = await import('../../src/main/status/engine');
  const { Store } = await import('../../src/main/store');
  const child = spawn('sleep', ['30']);
  afterAll(() => child.kill());

  it('moves the window’s session id to the live one, and adopts a hand-started claude', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-'));
    const store = new Store(join(dir, 'state.json'));
    store.update((s) => ({
      ...s,
      tabs: [{ id: 't-1', title: 'A', color: 'blue' }],
      windows: [
        { id: 'w-1', tabId: 't-1', title: 'PROJ-1 · orch', kind: 'claude', cwd: '/a', claude: { sessionId: SID, name: 'PROJ-1 · orch', lastLaunch: { cwd: '/a', name: 'PROJ-1 · orch' }, startedAt: 'x', seen: true } },
        { id: 'w-2', tabId: 't-1', title: 'by hand', kind: 'shell', cwd: '/b' },
      ],
    }));
    const pushed: Win[][] = [];
    let agents = [{ pid: child.pid!, sessionId: SID2, status: 'idle' }];
    const ptys = { pid: (id: string) => (id === 'w-1' ? process.pid : undefined) };
    const engine = new StatusEngine({
      store,
      ptys: ptys as never,
      claudePath: '/bin/true',
      pushStatuses: () => {},
      pushWindows: (w) => pushed.push(w),
      onNeedsYou: () => {},
      readAgentsFn: async () => agents,
    });
    await engine.pollAgents();
    expect(store.get().windows[0]?.claude?.sessionId).toBe(SID2);
    expect(pushed.at(-1)?.[0]?.id).toBe('w-1');
    expect(engine.statusOf('w-1')).toBe('idle');

    // A shell where the user typed `claude` themselves becomes a Claude window (so it can be resumed).
    ptys.pid = (id: string) => (id === 'w-2' ? process.pid : undefined);
    agents = [{ pid: child.pid!, sessionId: SID, status: 'busy', name: 'by hand' } as never];
    await engine.pollAgents();
    const w2 = store.get().windows[1]!;
    expect(w2.kind).toBe('claude');
    expect(w2.claude).toMatchObject({ sessionId: SID, name: 'by hand', seen: true });
    expect(engine.statusOf('w-2')).toBe('busy');
    expect(engine.statusOf('w-1')).toBe('exited');
    // w-2 was seen busy: a turn ran. w-1's followed session never was.
    expect(w2.claude?.talked).toBe(true);
    expect(store.get().windows[0]?.claude?.talked).toBeUndefined();
  });

  it('marks a session as talked only once a turn runs, and forgets it when the session id moves on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-'));
    const store = new Store(join(dir, 'state.json'));
    store.update((s) => ({
      ...s,
      tabs: [{ id: 't-1', title: 'A', color: 'blue' }],
      windows: [{ id: 'w-1', tabId: 't-1', title: 'META', kind: 'claude', cwd: '/a', claude: { sessionId: SID, name: 'META', lastLaunch: { cwd: '/a', name: 'META' }, startedAt: 'x', seen: false } }],
    }));
    let agents = [{ pid: child.pid!, sessionId: SID, status: 'idle' }];
    const engine = new StatusEngine({
      store,
      ptys: { pid: () => process.pid } as never,
      claudePath: '/bin/true',
      pushStatuses: () => {},
      pushWindows: () => {},
      onNeedsYou: () => {},
      readAgentsFn: async () => agents,
    });
    const claude = () => store.get().windows[0]!.claude!;
    await engine.pollAgents();
    expect(claude()).toMatchObject({ seen: true });
    expect(claude().talked).toBeUndefined(); // started, idle, never asked anything: nothing to resume
    agents = [{ pid: child.pid!, sessionId: SID, status: 'busy' }];
    await engine.pollAgents();
    expect(claude().talked).toBe(true);
    agents = [{ pid: child.pid!, sessionId: SID, status: 'idle' }];
    await engine.pollAgents();
    expect(claude().talked).toBe(true); // stays
    agents = [{ pid: child.pid!, sessionId: SID2, status: 'idle' }]; // /clear: a new, empty session
    await engine.pollAgents();
    expect(claude()).toMatchObject({ sessionId: SID2 });
    expect(claude().talked).toBeUndefined();
    // A Stop event from META's hook also counts (a turn shorter than one poll).
    engine.events.stopped.add(SID2);
    await engine.pollAgents();
    expect(claude().talked).toBe(true);
  });
});

describe('LinuxProcSource', async () => {
  const { LinuxProcSource, subtree } = await import('../../src/main/proc');
  function fixture(withChildren: boolean): string {
    const root = mkdtempSync(join(tmpdir(), 'procsrc-'));
    const proc = (pid: number, ppid: number, comm: string, kids: number[]) => {
      mkdirSync(join(root, String(pid), 'task', String(pid)), { recursive: true });
      writeFileSync(join(root, String(pid), 'stat'), `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 ${pid} 0`);
      if (withChildren) writeFileSync(join(root, String(pid), 'task', String(pid), 'children'), kids.map((k) => `${k} `).join(''));
    };
    proc(100, 1, 'bash', [200]);
    proc(200, 100, 'node', [300]);
    proc(300, 200, 'claude', []);
    proc(999, 1, 'other', []);
    return root;
  }
  it('walks only the roots’ subtrees through the children files', async () => {
    const t = await new LinuxProcSource(fixture(true)).snapshot([100]);
    expect([...t.keys()].sort()).toEqual([100, 200, 300]);
    expect(t.get(100)).toMatchObject({ comm: 'bash', tpgid: 100 });
  });
  it('falls back to a full scan when the kernel has no children files', async () => {
    const t = await new LinuxProcSource(fixture(false)).snapshot([100]);
    expect([...t.keys()].sort()).toEqual([100, 200, 300]);
  });
  it('gives nothing for no roots or a gone root', async () => {
    const src = new LinuxProcSource(fixture(true));
    expect((await src.snapshot([])).size).toBe(0);
    expect((await src.snapshot([4242])).size).toBe(0);
  });
  it('subtree keeps roots and their descendants', () => {
    const t = new Map<number, ProcStat>([
      [1, { pid: 1, comm: 'init', ppid: 0 }],
      [10, { pid: 10, comm: 'bash', ppid: 1 }],
      [11, { pid: 11, comm: 'claude', ppid: 10 }],
      [20, { pid: 20, comm: 'bash', ppid: 1 }],
    ]);
    expect([...subtree(t, [10]).keys()]).toEqual([10, 11]);
  });
});

describe('StatusEngine agents cadence', async () => {
  const { StatusEngine } = await import('../../src/main/status/engine');
  const { Store } = await import('../../src/main/store');
  function engine(shells: Record<string, number>) {
    const dir = mkdtempSync(join(tmpdir(), 'cadence-'));
    const store = new Store(join(dir, 'state.json'));
    store.update((s) => ({
      ...s,
      tabs: [{ id: 't-1', title: 'A', color: 'blue' }],
      windows: Object.keys(shells).map((id) => ({ id, tabId: 't-1', title: id, kind: 'shell' as const, cwd: '/' })),
    }));
    let now = 1_000_000;
    let reads = 0;
    const e = new StatusEngine({
      store,
      ptys: { pid: (id: string) => shells[id] },
      claudePath: '/bin/true',
      pushStatuses: () => {},
      pushWindows: () => {},
      onNeedsYou: () => {},
      procs: { snapshot: async () => new Map() },
      readAgentsFn: async () => (reads++, []),
      now: () => now,
    });
    return { e, tick: (ms: number) => (now += ms), reads: () => reads };
  }
  it('never polls with no shell open', () => {
    expect(engine({}).e.agentsDue()).toBe(false);
  });
  it('polls every 30 s with shells but no claude, every 2 s while one is starting', async () => {
    const c = engine({ 'w-1': 4242 });
    expect(c.e.agentsDue()).toBe(true);
    await c.e.pollAgents();
    expect(c.reads()).toBe(1);
    c.tick(5_000);
    expect(c.e.agentsDue()).toBe(false);
    c.tick(25_000);
    expect(c.e.agentsDue()).toBe(true);
    await c.e.pollAgents();
    c.e.markTyped('w-1');
    c.tick(2_000);
    expect(c.e.agentsDue()).toBe(true);
  });
});
