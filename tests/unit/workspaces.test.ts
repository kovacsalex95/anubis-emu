import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeWindow, createWindow, mergeLayout, publicState, setWorkspaceItems } from '../../src/main/stateMerge';
import { freshState, loadState } from '../../src/main/store';
import { LayoutSaveSchema, migrateTitleAuto, normalizeWorkspaces, PersistedStateSchema, type PersistedState, type Workspace } from '../../src/shared/state';
import { autoWorkspaceTitle, nthWorkspace, reorderWorkspaces, sortedWorkspaces, stepWorkspace, tabsOf } from '../../src/shared/workspaces';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const SID = '6f1c2b0e-1111-4222-8333-944455556666';

/** A state.json as an older build wrote it: tabs, windows (one with Claude info), settings, secrets, launch files. */
function oldProfile(): Record<string, unknown> {
  return {
    version: 1,
    tabs: [
      { id: 't-1', title: 'ABC-123', color: 'blue', projectKey: 'ABC-123', layout: { grid: { root: {} } }, order: 2 },
      { id: 't-2', title: 'Tab 2', color: 'teal', collapsed: true },
      { id: 't-3', title: 'Side', color: 'pink' },
    ],
    windows: [
      {
        id: 'w-1', tabId: 't-1', title: 'ABC-123 · orch', kind: 'claude', cwd: '/home/you/dev/app', projectKey: 'ABC-123',
        claude: { sessionId: SID, name: 'ABC-123 · orch', lastLaunch: { cwd: '/home/you/dev/app', name: 'ABC-123 · orch' }, startedAt: '2026-01-02T03:04:05Z', seen: true, talked: true },
      },
      { id: 'w-2', tabId: 't-1', title: 'worker', kind: 'shell', cwd: '/home/you/dev/app', parentWinId: 'w-1', order: 1 },
      { id: 'w-3', tabId: 't-2', title: 'shell 1', kind: 'shell', cwd: '/home/you', color: 'green' },
    ],
    activeTabId: 't-2',
    settings: {
      workspaceRoots: ['/home/you/dev'],
      metaRoot: '',
      autoEnter: false,
      jira: { site: 'your-site.atlassian.net', email: 'alice@example.com', baseUrlMode: 'gateway', cloudId: 'c-1', hidden: ['ABC-9'] },
      ui: { view: 'jira', sidebarWidth: 300, sidebarOpen: false, collapsedGroups: ['projects:parked'] },
    },
    handledLaunchFiles: ['/home/you/dev/app/docs/a.launch.json'],
    secrets: { jiraToken: 'ciphertext' },
  };
}

function ws(id: string, extra: Partial<Workspace> = {}): Workspace {
  return { id, title: id, titleAuto: false, color: 'blue', activeTabId: null, items: { projects: [], dirs: [], jira: [] }, openNote: null, ...extra };
}

function twoWorkspaces(): PersistedState {
  const s = PersistedStateSchema.parse(oldProfile());
  s.workspaces.push(ws('ws-2'));
  s.tabs.push({ id: 't-9', title: 'Other', color: 'red', workspaceId: 'ws-2' }, { id: 't-8', title: 'Other 2', color: 'red', workspaceId: 'ws-2' });
  s.windows.push({ id: 'w-9', tabId: 't-9', title: 'x', kind: 'shell', cwd: '/h' });
  return normalizeWorkspaces(s);
}

describe('the workspace migration', () => {
  it('puts every tab of an older state into one workspace, "Main", with today’s selected tab', () => {
    const s = PersistedStateSchema.parse(oldProfile());
    expect(s.workspaces).toEqual([{ id: 'ws-main', title: 'Main', titleAuto: false, color: 'blue', activeTabId: 't-2', items: { projects: [], dirs: [], jira: [] }, openNote: null }]);
    expect(s.activeWorkspaceId).toBe('ws-main');
    expect(s.activeTabId).toBe('t-2');
    expect(s.tabs.map((t) => t.workspaceId)).toEqual(['ws-main', 'ws-main', 'ws-main']);
  });

  it('loses nothing: tabs, layouts, windows, Claude info, settings, secrets and launch files are kept', () => {
    const raw = oldProfile();
    const s = PersistedStateSchema.parse(raw);
    const { workspaces: _w, activeWorkspaceId: _a, ...rest } = s;
    // Besides its workspace, each tab and window gains only whether its title is automatic (migrateTitleAuto).
    const tabs = (migrateTitleAuto(raw.tabs) as object[]).map((t) => ({ ...t, workspaceId: 'ws-main' }));
    expect({ ...rest, tabs }).toEqual({ ...rest, tabs: s.tabs });
    expect(s.tabs[0]).toEqual({ ...(migrateTitleAuto(raw.tabs) as object[])[0], workspaceId: 'ws-main' });
    expect(s.windows).toEqual(migrateTitleAuto(raw.windows));
    expect(s.secrets.jiraToken).toBe('ciphertext');
    expect(s.handledLaunchFiles).toEqual(['/home/you/dev/app/docs/a.launch.json']);
    expect(s.settings.ui.view).toBe('jira');
    expect(s.settings.jira.hidden).toEqual(['ABC-9']);
    expect(s.settings.autoEnter).toBe(false);
  });

  it('loads an older file from disk the same way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-ws-'));
    const file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify(oldProfile()));
    const s = loadState(file);
    expect(s.workspaces.map((w) => w.title)).toEqual(['Main']);
    expect(s.windows).toHaveLength(3);
    expect(s.secrets.jiraToken).toBe('ciphertext');
  });

  it('gives a fresh profile one empty workspace', () => {
    const s = freshState();
    expect(s.workspaces).toHaveLength(1);
    expect(s.workspaces[0]?.activeTabId).toBeNull();
    expect(s.activeWorkspaceId).toBe('ws-main');
  });

  it('is idempotent, and keeps a state that already has workspaces as it is', () => {
    const once = twoWorkspaces();
    expect(normalizeWorkspaces(once)).toEqual(once);
    const withFlags = { ...once, tabs: migrateTitleAuto(once.tabs), windows: migrateTitleAuto(once.windows) };
    expect(PersistedStateSchema.parse(JSON.parse(JSON.stringify(once)))).toEqual(withFlags);
    expect(PersistedStateSchema.parse(JSON.parse(JSON.stringify(withFlags)))).toEqual(withFlags);
  });

  it('repairs what a hand-edited file may hold', () => {
    const raw: Record<string, unknown> = {
      ...oldProfile(),
      workspaces: [
        { id: 'ws-a', title: 'A', color: 'red', activeTabId: 't-3', items: { projects: ['ABC-1', 'bad key'], dirs: ['relative'], jira: ['ABC-2'] } },
        { id: 'ws-a', title: 'dup', color: 'red' },
        { id: 'ws-b', title: 'B', color: 'teal', activeTabId: 't-1' },
      ],
      activeWorkspaceId: 'ws-gone',
    };
    raw.tabs = (raw.tabs as object[]).map((t, i) => ({ ...t, workspaceId: i === 2 ? 'ws-unknown' : 'ws-b' }));
    const s = PersistedStateSchema.parse(raw);
    expect(s.workspaces.map((w) => w.id)).toEqual(['ws-a', 'ws-b']);
    expect(s.activeWorkspaceId).toBe('ws-a');
    // The tab with an unknown workspace joins the active one, which then shows it.
    expect(s.tabs.map((t) => t.workspaceId)).toEqual(['ws-b', 'ws-b', 'ws-a']);
    expect(s.workspaces[0]?.activeTabId).toBe('t-3');
    expect(s.workspaces[1]?.activeTabId).toBe('t-1');
    expect(s.activeTabId).toBe('t-3');
    // A list with a bad entry is dropped as a whole, never half-trusted; the good lists stay.
    expect(s.workspaces[0]?.items).toEqual({ projects: [], dirs: [], jira: ['ABC-2'] });
  });

  it('checks the items: project keys, absolute folders, Jira keys', () => {
    const s = PersistedStateSchema.parse({
      version: 1,
      workspaces: [{ id: 'ws-a', title: 'A', color: 'red', items: { projects: ['ABC-1', 'NOJIRA-side-tool'], dirs: ['/home/you/dev'], jira: ['ABC-123'] } }],
    });
    expect(s.workspaces[0]?.items).toEqual({ projects: ['ABC-1', 'NOJIRA-side-tool'], dirs: ['/home/you/dev'], jira: ['ABC-123'] });
  });
});

describe('workspace merge rules', () => {
  const winsOf = (s: PersistedState) => s.windows.map((w) => ({ id: w.id, tabId: w.tabId, title: w.title, cwd: w.cwd }));

  it('keeps each workspace’s selected tab inside it', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, {
      tabs: cur.tabs,
      windows: winsOf(cur),
      activeTabId: 't-8',
      workspaces: cur.workspaces.map((w) => (w.id === 'ws-main' ? { ...w, activeTabId: 't-9' } : w)),
      activeWorkspaceId: 'ws-2',
    });
    expect(next.activeWorkspaceId).toBe('ws-2');
    expect(next.activeTabId).toBe('t-8');
    expect(next.workspaces.find((w) => w.id === 'ws-2')?.activeTabId).toBe('t-8');
    // 't-9' is not Main's: Main falls back to its first tab.
    expect(next.workspaces.find((w) => w.id === 'ws-main')?.activeTabId).toBe('t-1');
  });

  it('switching back shows the tab that was selected there', () => {
    const cur = twoWorkspaces();
    const away = mergeLayout(cur, { tabs: cur.tabs, windows: [], activeTabId: 't-9', workspaces: cur.workspaces, activeWorkspaceId: 'ws-2' });
    const back = mergeLayout(away, { tabs: away.tabs, windows: [], activeTabId: 't-2', workspaces: away.workspaces, activeWorkspaceId: 'ws-main' });
    expect(back.activeTabId).toBe('t-2');
    expect(back.workspaces.find((w) => w.id === 'ws-2')?.activeTabId).toBe('t-9');
  });

  it('moves a tab to another workspace, and refuses a move to one that does not exist', () => {
    const cur = twoWorkspaces();
    const moved = mergeLayout(cur, {
      tabs: cur.tabs.map((t) => (t.id === 't-3' ? { ...t, workspaceId: 'ws-2' } : t.id === 't-2' ? { ...t, workspaceId: 'ws-nope' } : t)),
      windows: [],
      activeTabId: 't-2',
    });
    expect(moved.tabs.find((t) => t.id === 't-3')?.workspaceId).toBe('ws-2');
    expect(moved.tabs.find((t) => t.id === 't-2')?.workspaceId).toBe('ws-main');
    // Its windows go along: they belong to the tab.
    expect(moved.windows.find((w) => w.id === 'w-3')?.tabId).toBe('t-2');
  });

  it('closing the last tab of a workspace leaves it empty', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: cur.tabs.filter((t) => t.workspaceId !== 'ws-2'), windows: [], activeTabId: null, activeWorkspaceId: 'ws-2' });
    expect(next.workspaces.map((w) => w.id)).toEqual(['ws-main', 'ws-2']);
    expect(next.workspaces[1]?.activeTabId).toBeNull();
    expect(next.activeWorkspaceId).toBe('ws-2');
    expect(next.activeTabId).toBeNull();
    expect(next.windows.some((w) => w.id === 'w-9')).toBe(false);
  });

  it('deleting a workspace removes its tabs and ends their windows, even when the save still lists the tabs', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: cur.tabs, windows: winsOf(cur), activeTabId: 't-1', workspaces: cur.workspaces.filter((w) => w.id !== 'ws-2') });
    expect(next.workspaces.map((w) => w.id)).toEqual(['ws-main']);
    expect(next.tabs.map((t) => t.id)).toEqual(['t-1', 't-2', 't-3']);
    expect(next.windows.map((w) => w.id)).toEqual(['w-1', 'w-2', 'w-3']);
  });

  it('there is always at least one workspace: a save with none is refused, one without the field keeps main’s', () => {
    expect(LayoutSaveSchema.safeParse({ tabs: [], windows: [], activeTabId: null, workspaces: [] }).success).toBe(false);
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: cur.tabs, windows: [], activeTabId: null });
    expect(next.workspaces.map((w) => w.id)).toEqual(['ws-main', 'ws-2']);
  });

  it('an unknown active workspace falls back to the first', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: cur.tabs, windows: [], activeTabId: null, activeWorkspaceId: 'ws-zz' });
    expect(next.activeWorkspaceId).toBe('ws-main');
  });

  it('a new tab with no workspace joins the active one', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: [...cur.tabs, { id: 't-new', title: 'n', color: 'blue' }], windows: [], activeTabId: 't-new' });
    expect(next.tabs.find((t) => t.id === 't-new')?.workspaceId).toBe('ws-main');
    expect(next.activeTabId).toBe('t-new');
  });

  it('a window’s parent must still be in its tab after a tab moves workspaces (windows move with their tab)', () => {
    const cur = twoWorkspaces();
    const next = mergeLayout(cur, { tabs: cur.tabs.map((t) => (t.id === 't-1' ? { ...t, workspaceId: 'ws-2' } : t)), windows: [], activeTabId: null });
    expect(next.windows.find((w) => w.id === 'w-2')?.parentWinId).toBe('w-1');
  });
});

describe('creating windows in workspaces', () => {
  it('a new tab joins the workspace it names', () => {
    const res = createWindow(twoWorkspaces(), { id: 'w-new', tab: { id: 't-new', title: 'n', color: 'blue', workspaceId: 'ws-2' }, cwd: '/', title: 's' }, '/h');
    if (!res.ok) throw new Error('refused');
    expect(res.state.tabs.find((t) => t.id === 't-new')?.workspaceId).toBe('ws-2');
  });
  it('refuses a new tab in a workspace that does not exist', () => {
    const res = createWindow(twoWorkspaces(), { id: 'w-new', tab: { id: 't-new', title: 'n', color: 'blue', workspaceId: 'ws-nope' }, cwd: '/', title: 's' }, '/h');
    expect(res).toEqual({ ok: false, error: 'workspace' });
  });
  it('a new tab naming no workspace joins the active one; an existing tab keeps its own', () => {
    const cur = twoWorkspaces();
    const a = createWindow(cur, { id: 'w-new', tab: { id: 't-new', title: 'n', color: 'blue' }, cwd: '/', title: 's' }, '/h');
    expect(a.ok && a.state.tabs.find((t) => t.id === 't-new')?.workspaceId).toBe('ws-main');
    const b = createWindow(cur, { id: 'w-new', tab: { id: 't-9', title: 'Other', color: 'red', workspaceId: 'ws-main' }, cwd: '/', title: 's' }, '/h');
    expect(b.ok && b.state.tabs.find((t) => t.id === 't-9')?.workspaceId).toBe('ws-2');
  });
  it('closing a window keeps the workspaces as they are', () => {
    const cur = twoWorkspaces();
    expect(closeWindow(cur, 'w-9').workspaces).toEqual(cur.workspaces);
  });
  it('the page gets the workspaces and the active one', () => {
    const pub = publicState(twoWorkspaces(), '/home/you');
    expect(pub.workspaces.map((w) => w.id)).toEqual(['ws-main', 'ws-2']);
    expect(pub.activeWorkspaceId).toBe('ws-main');
    expect(pub).not.toHaveProperty('secrets');
  });
});

describe('the top bar helpers', () => {
  const list = [ws('a', { title: 'Workspace 1' }), ws('b', { title: 'Example project', order: 0 }), ws('c', { title: 'Workspace 3' })];

  it('orders by a manual order, else list order', () => {
    expect(sortedWorkspaces([ws('a'), ws('b'), ws('c')]).map((w) => w.id)).toEqual(['a', 'b', 'c']);
    expect(sortedWorkspaces([ws('a', { order: 2 }), ws('b', { order: 0 }), ws('c', { order: 1 })]).map((w) => w.id)).toEqual(['b', 'c', 'a']);
  });
  it('names a new workspace with the lowest free number, and keeps a fitting automatic name', () => {
    expect(autoWorkspaceTitle(null, list)).toBe('Workspace 2');
    expect(autoWorkspaceTitle(null, [])).toBe('Workspace 1');
    expect(autoWorkspaceTitle(list[2]!, list)).toBe('Workspace 3');
    // A renamed workspace that turns "Automatic name" back on gets a free number.
    expect(autoWorkspaceTitle(list[1]!, list)).toBe('Workspace 2');
    // A clash (two "Workspace 1") is resolved for the one being named.
    expect(autoWorkspaceTitle({ ...ws('d'), title: 'Workspace 1' }, list)).toBe('Workspace 2');
  });
  it('steps through the bar, wrapping around, and jumps to the n-th', () => {
    const l = [ws('a'), ws('b'), ws('c')];
    expect(stepWorkspace(l, 'a', 1)).toBe('b');
    expect(stepWorkspace(l, 'c', 1)).toBe('a');
    expect(stepWorkspace(l, 'a', -1)).toBe('c');
    expect(nthWorkspace(l, 2)).toBe('b');
    expect(nthWorkspace(l, 9)).toBeNull();
  });
  it('reorders by writing every position', () => {
    const l = [ws('a'), ws('b'), ws('c')];
    const moved = reorderWorkspaces(l, 'c', 0);
    expect(sortedWorkspaces(moved).map((w) => w.id)).toEqual(['c', 'a', 'b']);
    expect(moved.map((w) => w.id)).toEqual(['a', 'b', 'c']);
    expect(sortedWorkspaces(reorderWorkspaces(moved, 'c', 99)).map((w) => w.id)).toEqual(['a', 'b', 'c']);
    expect(reorderWorkspaces(l, 'zz', 0)).toEqual(l);
  });
  it('lists one workspace’s tabs', () => {
    expect(tabsOf([{ id: 1, workspaceId: 'a' }, { id: 2, workspaceId: 'b' }, { id: 3, workspaceId: 'a' }], 'a').map((t) => t.id)).toEqual([1, 3]);
  });
});

describe('workspace items are main\'s', () => {
  const items = { projects: ['ABC-1'], dirs: ['/home/you/dev/app'], jira: ['ABC-123'] };
  it('setWorkspaceItems stores them on a known workspace, and refuses an unknown one', () => {
    const cur = twoWorkspaces();
    const next = setWorkspaceItems(cur, 'ws-2', items)!;
    expect(next.workspaces.find((w) => w.id === 'ws-2')?.items).toEqual(items);
    expect(next.workspaces.find((w) => w.id === 'ws-main')?.items).toEqual({ projects: [], dirs: [], jira: [] });
    expect(setWorkspaceItems(cur, 'ws-nope', items)).toBeNull();
  });
  it('a layout save cannot change them, and a new workspace in a save starts with none', () => {
    const cur = setWorkspaceItems(twoWorkspaces(), 'ws-2', items)!;
    const forged = cur.workspaces.map((w) => ({ ...w, items: { projects: ['NOJIRA-side-tool'], dirs: ['/'], jira: [] } }));
    const next = mergeLayout(cur, { tabs: cur.tabs, windows: [], activeTabId: cur.activeTabId, workspaces: [...forged, ws('ws-3', { items: { projects: ['ABC-9'], dirs: [], jira: [] } })] });
    expect(next.workspaces.find((w) => w.id === 'ws-2')?.items).toEqual(items);
    expect(next.workspaces.find((w) => w.id === 'ws-main')?.items).toEqual({ projects: [], dirs: [], jira: [] });
    expect(next.workspaces.find((w) => w.id === 'ws-3')?.items).toEqual({ projects: [], dirs: [], jira: [] });
  });
  it('they survive a save without workspaces, and a reload from disk', () => {
    const cur = setWorkspaceItems(twoWorkspaces(), 'ws-2', items)!;
    const next = mergeLayout(cur, { tabs: cur.tabs, windows: [], activeTabId: cur.activeTabId });
    expect(next.workspaces.find((w) => w.id === 'ws-2')?.items).toEqual(items);
    const again = PersistedStateSchema.parse(JSON.parse(JSON.stringify(next)));
    expect(again.workspaces.find((w) => w.id === 'ws-2')?.items).toEqual(items);
  });
});

