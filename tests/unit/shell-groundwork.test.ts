import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeLayout, validParents } from '../../src/main/stateMerge';
import { freshState, loadState } from '../../src/main/store';
import { LayoutSaveSchema, SettingsPatchSchema, type Win } from '../../src/shared/state';
import { SnapshotSchema } from '../../src/shared/meta';
import { toView } from '../../src/main/meta/bridge';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

/** An older state.json: none of the newer fields. */
const OLD = {
  version: 1,
  tabs: [{ id: 't-1', title: 'A', color: 'blue', projectKey: 'PROJ-1', layout: { grid: {} } }],
  windows: [{ id: 'w-1', tabId: 't-1', title: 'shell 1', kind: 'shell', cwd: '/home/a' }],
  activeTabId: 't-1',
  settings: {
    devRoot: '/home/a/dev',
    metaRoot: '/home/a/dev/meta',
    autoEnter: true,
    defaultPermissionMode: 'plan',
    notifications: false,
    jira: { site: 'x.atlassian.net', email: 'a@b.cd', baseUrlMode: 'site', cloudId: '' },
  },
  handledLaunchFiles: ['/x.launch.json'],
  secrets: { jiraToken: 'Y2lwaGVy' },
};

function load(obj: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'anubis-shell-'));
  const file = join(dir, 'state.json');
  writeFileSync(file, JSON.stringify(obj));
  return loadState(file);
}

describe('schema defaults', () => {
  it('loads an old state.json unchanged, with the new settings at their defaults', () => {
    const s = load(OLD);
    // Each tab now names its workspace (the migration's "Main") and whether its title is automatic (an app-made
    // `shell 1` is; the tab's `A` is the user's). Nothing else changes.
    expect(s.tabs).toEqual(OLD.tabs.map((t) => ({ ...t, workspaceId: 'ws-main', titleAuto: false })));
    expect(s.windows).toEqual(OLD.windows.map((w) => ({ ...w, titleAuto: true })));
    expect(s.activeTabId).toBe('t-1');
    expect(s.handledLaunchFiles).toEqual(OLD.handledLaunchFiles);
    expect(s.secrets).toEqual(OLD.secrets);
    const { ui, projects, jira, terminal, wslDistro, notifications, ...rest } = s.settings;
    expect(wslDistro).toBe('');
    expect(terminal.fontSize).toBe(13);
    expect(notifications).toEqual({ needsYou: false, finished: false }); // the old boolean, for both kinds
    const { jira: oldJira, notifications: _n, devRoot, ...oldRest } = OLD.settings;
    expect(rest).toEqual({ ...oldRest, workspaceRoots: [devRoot], providers: [], activeProvider: '' }); // the old dev root became the one work folder; no provider
    expect(jira).toEqual({ ...oldJira, hidden: [] });
    expect(ui).toEqual({ view: 'sessions', sidebarWidth: 280, sidebarOpen: true, collapsedGroups: [], systemFrame: false }); // no frame setting yet: the app's own title bar
    expect(projects).toEqual({ showDone: false, showArchived: false });
  });
  it('a fresh state has the same defaults', () => {
    const s = freshState();
    expect(s.settings.ui.view).toBe('sessions');
    expect(s.settings.jira.hidden).toEqual([]);
  });
  it('a bad UI value falls back to its default instead of failing the whole file', () => {
    const s = load({ ...OLD, settings: { ...OLD.settings, ui: { view: 'nope', sidebarWidth: 9999, sidebarOpen: false } } });
    expect(s.windows).toHaveLength(1); // the file was not thrown away
    expect(s.settings.ui).toEqual({ view: 'sessions', sidebarWidth: 280, sidebarOpen: false, collapsedGroups: [], systemFrame: false });
    expect(load({ ...OLD, settings: { ...OLD.settings, ui: 'garbage' } }).settings.ui.view).toBe('sessions');
  });
  it('keeps a stored system-frame choice, and a bad one falls back to off alone', () => {
    const ui = { view: 'jira', sidebarWidth: 300, sidebarOpen: true, collapsedGroups: ['projects:parked'] };
    expect(load({ ...OLD, settings: { ...OLD.settings, ui: { ...ui, systemFrame: true } } }).settings.ui).toEqual({ ...ui, systemFrame: true });
    expect(load({ ...OLD, settings: { ...OLD.settings, ui: { ...ui, systemFrame: 'yes' } } }).settings.ui).toEqual({ ...ui, systemFrame: false });
  });
  it('keeps the new tab and window fields', () => {
    const s = load({
      ...OLD,
      tabs: [{ ...OLD.tabs[0], order: 2, collapsed: true }],
      windows: [{ ...OLD.windows[0], order: 1 }, { id: 'w-2', tabId: 't-1', title: 'w', kind: 'shell', cwd: '/', parentWinId: 'w-1' }],
    });
    expect(s.tabs[0]).toMatchObject({ order: 2, collapsed: true });
    expect(s.windows[0]?.order).toBe(1);
    expect(s.windows[1]?.parentWinId).toBe('w-1');
  });
  it('the page may patch ui and projects only with valid, whole objects', () => {
    expect(SettingsPatchSchema.safeParse({ ui: { view: 'jira', sidebarWidth: 300, sidebarOpen: true, collapsedGroups: [], systemFrame: true } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ ui: { view: 'jira' } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ ui: { view: 'jira', sidebarWidth: 300, sidebarOpen: true, collapsedGroups: [], systemFrame: 'yes' } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ ui: { view: 'x', sidebarWidth: 300, sidebarOpen: true, collapsedGroups: [], systemFrame: false } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ ui: { view: 'jira', sidebarWidth: 100, sidebarOpen: true, collapsedGroups: [], systemFrame: false } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ projects: { showDone: true, showArchived: false } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ jira: {} }).success).toBe(false);
  });
});

function win(id: string, tabId: string, parentWinId?: string): Win {
  return { id, tabId, title: id, kind: 'shell', cwd: '/', ...(parentWinId ? { parentWinId } : {}) };
}

describe('the parent check in main', () => {
  it('keeps a parent in the same tab', () => {
    const ws = [win('w-o', 't-1'), win('w-a', 't-1', 'w-o'), win('w-b', 't-1', 'w-a')];
    validParents(ws);
    expect(ws.map((w) => w.parentWinId)).toEqual([undefined, 'w-o', 'w-a']);
  });
  it('drops a missing parent', () => {
    const ws = [win('w-a', 't-1', 'w-gone')];
    validParents(ws);
    expect(ws[0]?.parentWinId).toBeUndefined();
  });
  it('drops a parent in another tab', () => {
    const ws = [win('w-o', 't-2'), win('w-a', 't-1', 'w-o')];
    validParents(ws);
    expect(ws[1]?.parentWinId).toBeUndefined();
  });
  it('drops a cycle (and a window that is its own parent)', () => {
    const ws = [win('w-a', 't-1', 'w-b'), win('w-b', 't-1', 'w-c'), win('w-c', 't-1', 'w-a'), win('w-s', 't-1', 'w-s')];
    validParents(ws);
    expect(ws[0]?.parentWinId).toBeUndefined(); // the first one in the loop is cut
    expect(ws[1]?.parentWinId).toBe('w-c'); // the rest is a valid chain now: b → c → (nothing)
    expect(ws[2]?.parentWinId).toBe('w-a');
    expect(ws[3]?.parentWinId).toBeUndefined();
  });
  it('a window under a cycle it is not part of keeps its own valid link', () => {
    const ws = [win('w-a', 't-1', 'w-b'), win('w-b', 't-1', 'w-a'), win('w-x', 't-1', 'w-a')];
    validParents(ws);
    expect(ws[2]?.parentWinId).toBe('w-a');
    expect(ws.filter((w) => w.parentWinId).length).toBe(2);
  });
  it('mergeLayout applies it to a page save, and keeps order', () => {
    const save = LayoutSaveSchema.parse({
      tabs: [{ id: 't-1', title: 'A', color: 'blue', order: 0 }, { id: 't-2', title: 'B', color: 'red' }],
      windows: [
        { id: 'w-o', tabId: 't-1', title: 'o', cwd: '/', order: 3 },
        { id: 'w-a', tabId: 't-1', title: 'a', cwd: '/', parentWinId: 'w-o' },
        { id: 'w-b', tabId: 't-2', title: 'b', cwd: '/', parentWinId: 'w-o' },
        { id: 'w-c', tabId: 't-1', title: 'c', cwd: '/', parentWinId: 'w-zz' },
      ],
      activeTabId: 't-1',
    });
    const cur = freshState();
    cur.tabs = save.tabs;
    cur.windows = save.windows.map((w) => ({ ...w, kind: 'shell' as const }));
    const next = mergeLayout(cur, save);
    expect(next.windows.map((w) => w.parentWinId)).toEqual([undefined, 'w-o', undefined, undefined]);
    expect(next.windows[0]?.order).toBe(3);
    expect(next.tabs[0]?.order).toBe(0);
  });
});

describe('snapshot fields for the tree and the views', () => {
  it('passes docs, the orchestrators, assignee and reassigned through, null when missing', () => {
    const snap = SnapshotSchema.parse({
      projects: {
        'PROJ-1': { key: 'PROJ-1', status: 'running', docs: '/home/a/docs/PROJ-1', orchestrator_session: 'PROJ-1 · orch', assignee: 'Someone', reassigned: true },
        'PROJ-2': { key: 'PROJ-2', status: 'parked' },
        'PROJ-3': { key: 'PROJ-3', status: 'running', orchestrator_session: 'PROJ-3 · orch', orchestrator_sessions: ['PROJ-3 · orch', 'PROJ-3 · orch api'] },
      },
    });
    const v = toView(snap, 1);
    if (!v.ok) throw new Error('not ok');
    const p1 = v.projects.find((p) => p.key === 'PROJ-1');
    const p2 = v.projects.find((p) => p.key === 'PROJ-2');
    // An older META sends one name: a one-item list. A newer one sends the list, which wins.
    expect(p1).toMatchObject({ docs: '/home/a/docs/PROJ-1', orchestratorSessions: ['PROJ-1 · orch'], assignee: 'Someone', reassigned: true });
    expect(p2).toMatchObject({ docs: null, orchestratorSessions: [], assignee: null, reassigned: null });
    expect(v.projects.find((p) => p.key === 'PROJ-3')!.orchestratorSessions).toEqual(['PROJ-3 · orch', 'PROJ-3 · orch api']);
    expect(SnapshotSchema.safeParse({ projects: { X: { key: 'X', status: 's', reassigned: 'yes' } } }).success).toBe(false);
  });
});
