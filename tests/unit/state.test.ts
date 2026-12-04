import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeWindow, createWindow, mergeLayout } from '../../src/main/stateMerge';
import { atomicWrite, freshState, loadState, Store } from '../../src/main/store';
import type { PersistedState } from '../../src/shared/state';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const SID = '6f1c2b0e-1111-4222-8333-944455556666';

function withClaude(): PersistedState {
  const s = freshState();
  s.tabs = [{ id: 't-1', title: 'A', color: 'blue' }];
  s.windows = [
    {
      id: 'w-1', tabId: 't-1', title: 'PROJ-1 · orch', kind: 'claude', cwd: '/home/a',
      claude: { sessionId: SID, name: 'PROJ-1 · orch', lastLaunch: { cwd: '/home/a', name: 'PROJ-1 · orch' }, startedAt: 'x' },
    },
  ];
  return s;
}

describe('mergeLayout', () => {
  it('keeps main’s kind and claude info, takes the page’s name and colour', () => {
    const next = mergeLayout(withClaude(), {
      tabs: [{ id: 't-1', title: 'A', color: 'red' }],
      windows: [{ id: 'w-1', tabId: 't-1', title: 'new name', cwd: '/elsewhere', color: 'green', kind: 'shell' }],
      activeTabId: 't-1',
    });
    expect(next.windows[0]?.kind).toBe('claude');
    expect(next.windows[0]?.claude?.sessionId).toBe(SID);
    expect(next.windows[0]?.cwd).toBe('/home/a');
    expect(next.windows[0]?.title).toBe('new name');
    expect(next.windows[0]?.color).toBe('green');
  });
  it('ignores windows main did not create, and duplicates', () => {
    const next = mergeLayout(withClaude(), {
      tabs: [{ id: 't-1', title: 'A', color: 'red' }],
      windows: [
        { id: 'w-1', tabId: 't-1', title: 'x', cwd: '/h', kind: 'shell' },
        { id: 'w-1', tabId: 't-1', title: 'dup', cwd: '/h' },
        { id: 'w-2', tabId: 't-1', title: 'invented', cwd: '/h' },
      ],
      activeTabId: 't-9',
    });
    expect(next.windows.map((w) => [w.id, w.title, w.kind])).toEqual([['w-1', 'x', 'claude']]);
    expect(next.activeTabId).toBe('t-1');
  });
  it('keeps a window the save does not mention (created after the save was sent), drops one whose tab is gone', () => {
    const cur = withClaude();
    cur.windows.push({ id: 'w-2', tabId: 't-1', title: 'new', kind: 'shell', cwd: '/h' });
    const kept = mergeLayout(cur, { tabs: [{ id: 't-1', title: 'A', color: 'blue' }], windows: [], activeTabId: 't-1' });
    expect(kept.windows.map((w) => w.id)).toEqual(['w-1', 'w-2']);
    const gone = mergeLayout(cur, { tabs: [], windows: [], activeTabId: null });
    expect(gone.windows).toEqual([]);
  });
  it('never touches secrets', () => {
    const cur = freshState();
    cur.secrets.jiraToken = 'cipher';
    const next = mergeLayout(cur, { tabs: [], windows: [], activeTabId: null });
    expect(next.secrets.jiraToken).toBe('cipher');
  });
});

describe('createWindow and closeWindow', () => {
  const tab = { id: 't-2', title: 'B', color: 'teal' as const };
  it('adds a shell window, and its tab when main does not have it yet', () => {
    const res = createWindow(withClaude(), { id: 'w-9', tab, cwd: '/srv', title: 'shell 1' }, '/home/u');
    if (!res.ok) throw new Error('refused');
    expect(res.win).toEqual({ id: 'w-9', tabId: 't-2', title: 'shell 1', titleAuto: true, kind: 'shell', cwd: '/srv' });
    expect(res.state.tabs.map((t) => t.id)).toEqual(['t-1', 't-2']);
  });
  it('refuses an id that exists, and drops a parent in another tab', () => {
    expect(createWindow(withClaude(), { id: 'w-1', tab, cwd: '/', title: 'x' }, '/h')).toEqual({ ok: false, error: 'exists' });
    const res = createWindow(withClaude(), { id: 'w-9', tab, cwd: '/', title: 'x', parentWinId: 'w-1' }, '/h');
    expect(res.ok && res.win.parentWinId).toBeUndefined();
    const same = createWindow(withClaude(), { id: 'w-9', tab: { id: 't-1', title: 'A', color: 'blue' }, cwd: '/', title: 'x', parentWinId: 'w-1' }, '/h');
    expect(same.ok && same.win.parentWinId).toBe('w-1');
  });
  it('closing a window frees its children', () => {
    const s = withClaude();
    s.windows.push({ id: 'w-2', tabId: 't-1', title: 'worker', kind: 'shell', cwd: '/h', parentWinId: 'w-1' });
    const next = closeWindow(s, 'w-1');
    expect(next.windows).toEqual([{ id: 'w-2', tabId: 't-1', title: 'worker', kind: 'shell', cwd: '/h' }]);
  });
});

describe('Store writes', () => {
  it('writes a burst of updates once, in the background; flushNow writes at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-store-'));
    const file = join(dir, 'state.json');
    const store = new Store(file, { writeDelayMs: 20 });
    for (let i = 0; i < 10; i++) store.update((s) => ({ ...s, handledLaunchFiles: [...s.handledLaunchFiles, `/f${i}`] }));
    expect(readdirSync(dir)).toEqual([]);
    await new Promise((r) => setTimeout(r, 60));
    await store.settled();
    expect(JSON.parse(readFileSync(file, 'utf8')).handledLaunchFiles).toHaveLength(10);
    store.update((s) => ({ ...s, handledLaunchFiles: [] }), { flush: true });
    expect(JSON.parse(readFileSync(file, 'utf8')).handledLaunchFiles).toEqual([]);
    expect(readdirSync(dir)).toEqual(['state.json']);
  });
  it('a background write that ends after flushNow does not bring back the older state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-store-'));
    const file = join(dir, 'state.json');
    const store = new Store(file, { writeDelayMs: 0 });
    store.update((s) => ({ ...s, handledLaunchFiles: ['/old'] }));
    await new Promise((r) => setTimeout(r, 1)); // the background write has started
    store.update((s) => ({ ...s, handledLaunchFiles: ['/new'] }), { flush: true });
    await store.settled();
    expect(JSON.parse(readFileSync(file, 'utf8')).handledLaunchFiles).toEqual(['/new']);
    expect(readdirSync(dir)).toEqual(['state.json']);
  });
  it('a fresh state has no work folder and no META folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-store-'));
    const store = new Store(join(dir, 'state.json'));
    expect(store.get().settings).toMatchObject({ workspaceRoots: [], metaRoot: '' });
  });
});

describe('state.json', () => {
  it('writes atomically and leaves no temp file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-state-'));
    const file = join(dir, 'state.json');
    atomicWrite(file, '{"a":1}');
    atomicWrite(file, '{"a":2}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":2}');
    expect(readdirSync(dir)).toEqual(['state.json']);
  });
  it('starts fresh and keeps a broken file aside', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-state-'));
    const file = join(dir, 'state.json');
    writeFileSync(file, '{not json');
    expect(loadState(file).tabs).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith('state.json.broken-'))).toBe(true);
  });
  it('fills defaults, including auto as the launch permission mode', () => {
    expect(freshState().settings.defaultPermissionMode).toBe('auto');
    expect(freshState().settings.autoEnter).toBe(true);
  });
});

describe('terminal settings', async () => {
  const { TerminalSettingsSchema, TerminalSettingsPatchSchema, zoomedSize } = await import('../../src/shared/state');
  it('defaults, and falls back field by field on bad values', () => {
    expect(freshState().settings.terminal).toEqual({ fontSize: 13, fontFamily: 'JetBrains Mono', scrollback: 10_000, copyOnSelect: false });
    expect(TerminalSettingsSchema.parse({ fontSize: 99, fontFamily: "x'; }", scrollback: 5, copyOnSelect: true })).toEqual({
      fontSize: 13,
      fontFamily: 'JetBrains Mono',
      scrollback: 10_000,
      copyOnSelect: true,
    });
  });
  it('a patch is refused, not reset, and a family cannot carry quotes', () => {
    expect(TerminalSettingsPatchSchema.safeParse({ fontSize: 14, fontFamily: 'Fira Code', scrollback: 5000, copyOnSelect: false }).success).toBe(true);
    expect(TerminalSettingsPatchSchema.safeParse({ fontSize: 14, fontFamily: "a', b", scrollback: 5000, copyOnSelect: false }).success).toBe(false);
  });
  it('zooms within bounds', () => {
    expect(zoomedSize(13, 1)).toBe(14);
    expect(zoomedSize(28, 1)).toBe(28);
    expect(zoomedSize(9, -1)).toBe(9);
    expect(zoomedSize(20, 0)).toBe(13);
  });
});

describe('tab orchestrator', () => {
  it('migrates an older project tab named after one of its orchestrators, and leaves the rest', async () => {
    const { migrateTabOrchestrator } = await import('../../src/shared/state');
    const out = migrateTabOrchestrator([
      { id: 't-1', title: 'ABC-1 · orch', projectKey: 'ABC-1' },
      { id: 't-2', title: 'ABC-1 · orch api', projectKey: 'ABC-1' },
      { id: 't-3', title: 'ABC-2 · orch', projectKey: 'ABC-1' },
      { id: 't-4', title: 'ABC-1', projectKey: 'ABC-1' },
      { id: 't-5', title: 'ABC-1 · orch' },
      { id: 't-6', title: 'ABC-1 · orch Bad', projectKey: 'ABC-1' },
      { id: 't-7', title: 'x', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch web' },
      'junk',
    ]) as Record<string, unknown>[];
    expect(out.map((t) => (typeof t === 'object' ? t.orchestrator : t))).toEqual(['ABC-1 · orch', 'ABC-1 · orch api', undefined, undefined, undefined, undefined, 'ABC-1 · orch web', 'junk']);
  });

  it('an older state.json loads with its orchestrator tabs marked, nothing else changed', async () => {
    const { PersistedStateSchema } = await import('../../src/shared/state');
    const st = PersistedStateSchema.parse({
      version: 1,
      tabs: [
        { id: 't-1', title: 'ABC-1 · orch api', color: 'blue', projectKey: 'ABC-1' },
        { id: 't-2', title: 'Tab 2', color: 'red' },
      ],
      windows: [],
    });
    expect(st.tabs.map((t) => [t.id, t.title, t.orchestrator, t.titleAuto])).toEqual([
      ['t-1', 'ABC-1 · orch api', 'ABC-1 · orch api', false],
      ['t-2', 'Tab 2', undefined, true],
    ]);
  });

  it('main keeps a tab\'s orchestrator only when it is one of the tab\'s own project', () => {
    const cur = freshState();
    const ws = cur.workspaces[0]!.id;
    const save = (orchestrator: string, projectKey?: string) =>
      mergeLayout(cur, {
        tabs: [{ id: 't-x', title: 'x', titleAuto: false, color: 'blue', workspaceId: ws, orchestrator, ...(projectKey ? { projectKey } : {}) }],
        windows: [],
        activeTabId: 't-x',
      }).tabs[0]!.orchestrator;
    expect(save('ABC-1 · orch api', 'ABC-1')).toBe('ABC-1 · orch api');
    expect(save('ABC-2 · orch', 'ABC-1')).toBeUndefined();
    expect(save('ABC-1 · w 1', 'ABC-1')).toBeUndefined();
    expect(save('ABC-1 · orch')).toBeUndefined();
  });
});
