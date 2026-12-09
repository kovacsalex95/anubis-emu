import { create } from 'zustand';
import { emptyItems, type Color, type WorkspaceItems, type ProjectsSettings, type Settings, type Tab, type TerminalSettings, type UiSettings, type Win, type Workspace } from '../../shared/state';
import { autoWorkspaceTitle, reorderWorkspaces, sortedWorkspaces, tabsOf } from '../../shared/workspaces';
import type { StatusMap } from '../../shared/status';
import { newId } from './ids';

export type NewWindow = {
  /** Picked by the caller when it must prepare the pane's placement first; generated otherwise. */
  id?: string;
  title?: string;
  cwd?: string;
  projectKey?: string;
  parentWinId?: string;
};

type AnubisStore = {
  loaded: boolean;
  home: string;
  /** First run: `~/dev` when it exists and no work folder is set. */
  suggestedRoot: string | null;
  settings: Settings | null;
  tabs: Tab[];
  windows: Win[];
  /** The shown tab: always the active workspace's own `activeTabId` (null when that workspace has no tab). */
  activeTabId: string | null;
  /** The workspaces (top bar), and the shown one. Every tab belongs to one; all of them stay mounted. */
  workspaces: Workspace[];
  activeWorkspaceId: string;
  /** Shells that have exited (the window stays until closed or restarted). */
  exited: Record<string, boolean>;
  searchOpen: Record<string, boolean>;
  activeWinId: string | null;
  statuses: StatusMap;
  setStatuses(m: StatusMap): void;

  load(): Promise<void>;
  /**
   * A new tab, shown at once, in the shown workspace. `opts.workspaceId` makes it in another workspace (shown only when
   * that one is shown and `opts.activate` is not false).
   */
  addTab(title?: string, color?: Color, projectKey?: string, opts?: { workspaceId?: string; activate?: boolean; orchestrator?: string }): string;
  /** Marks a project tab as made for one of its orchestrators (a workspace following it). */
  setTabOrchestrator(tabId: string, orchestrator: string): void;
  /** Closes the tab's windows (main ends their shells) and removes the tab. */
  closeTab(tabId: string): void;
  /** The user's rename: also stops automatic names for the tab (no-op when the title is unchanged). */
  renameTab(tabId: string, title: string): void;
  setTabColor(tabId: string, color: Color): void;
  /** Shows the tab, switching to its workspace when it is in another one (the content area shows the tab). */
  setActiveTab(tabId: string): void;
  /**
   * What the content area shows (decisions.md "Notes"): the shown tab, or the workspace's open note. The page's own
   * choice, not saved: the Sessions button shows the tab, the Notes button the note, and anything that shows a tab
   * shows it here too. The open note itself is kept, so Notes brings it back.
   */
  content: 'tab' | 'note';
  showContent(content: 'tab' | 'note'): void;
  /** Closes the workspace's open note (its × button, decisions.md "Notes"). */
  closeNote(workspaceId: string): void;
  /** Shows a note in place of the workspace's tab (main checked it and stored it). */
  applyOpenNotes(openNotes: Record<string, string | null>): void;
  /** A new, empty workspace (`Workspace N`, automatic name), shown at once; resolves with its id. */
  addWorkspace(): string;
  /** Shows the workspace, with the tab that was selected there. */
  switchWorkspace(id: string): void;
  renameWorkspace(id: string, title: string): void;
  setWorkspaceColor(id: string, color: Color): void;
  /** Turns the automatic name on (recomputed at once) or off (the name stays). */
  setWorkspaceAuto(id: string, on: boolean): void;
  /** Removes the workspace, its tabs and their windows (main ends the shells). The last workspace stays. */
  deleteWorkspace(id: string): void;
  /**
   * Items main accepted (`workspaces.setItems`): stored, and the automatic name follows them.
   */
  applyWorkspaceItems(id: string, items: WorkspaceItems): void;
  /** Moves the workspace to `index` in the top bar. */
  moveWorkspace(id: string, index: number): void;
  /** Moves a tab (and its windows) to another workspace; the shown workspace stays. */
  moveTabToWorkspace(tabId: string, workspaceId: string): void;
  setLayout(tabId: string, layout: unknown): void;
  /** Main creates the window (its shell opens when the pane mounts); resolves with its id. */
  addWindow(tabId: string, opts?: NewWindow): Promise<string>;
  /** Main removes the window and ends its shell. */
  closeWindow(winId: string): void;
  /** The user's rename: also stops automatic names for the window (no-op when the title is unchanged). */
  renameWindow(winId: string, title: string): void;
  /** An automatic name: applied only while the title is automatic. */
  setAutoTitle(kind: 'tab' | 'win', id: string, title: string): void;
  /** The "Automatic name" checkbox. */
  setTitleAuto(kind: 'tab' | 'win', id: string, on: boolean): void;
  setWindowColor(winId: string, color: Color | undefined): void;
  setExited(winId: string, exited: boolean): void;
  setSearchOpen(winId: string, open: boolean): void;
  setActiveWin(winId: string | null): void;
  /** Main's settings (an answer or a `settings:changed` push). */
  setSettings(settings: Settings): void;
  mergeMainWindows(windows: Win[]): void;

  /** Sets or clears a window's parent. Main drops a parent that is missing, in another tab, or makes a cycle. */
  setWinParent(winId: string, parentWinId: string | null): void;
  setWinOrder(winId: string, order: number | null): void;
  setTabOrder(tabId: string, order: number | null): void;
  setTabCollapsed(tabId: string, collapsed: boolean): void;
  /**
   * `settings.ui` (view, sidebar, collapsed groups): applied at once and sent to main. `local`: not sent yet (a
   * sidebar drag sends once, on release, with `commitUi`).
   */
  setUi(patch: Partial<UiSettings>, opts?: { local?: boolean }): void;
  commitUi(): void;
  /** `settings.projects` (the Projects view's filters). */
  setProjectsSettings(patch: Partial<ProjectsSettings>): void;
  /** `settings.jira.hidden` (the Jira view): the whole list, at most 500 issue keys. */
  setJiraHidden(keys: string[]): void;
  /** `settings.terminal` (font, scrollback, copy on select; zoom). */
  setTerminal(patch: Partial<TerminalSettings>): void;
};

let loading: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** A `ui` change not sent to main yet (a sidebar drag): a push from main does not undo it. */
let uiPending = false;

function snapshot(s: AnubisStore) {
  return {
    tabs: s.tabs,
    windows: s.windows.map(({ claude: _c, ...w }) => w),
    activeTabId: s.activeTabId,
    workspaces: s.workspaces,
    activeWorkspaceId: s.activeWorkspaceId,
  };
}

/** Sends the layout (tabs, names, colours, tree order) now. */
export function persistNow(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const s = useAnubis.getState();
  if (!s.loaded) return Promise.resolve();
  return window.anubis.state.save(snapshot(s)).catch((err: unknown) => {
    console.error('state save refused', err);
  });
}

function schedulePersist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void persistNow(), 300);
}

/** Logs a call main refused (settings, window close); the page keeps its own state. */
function reportRefusal(p: Promise<unknown>): void {
  p.catch((err: unknown) => console.error('settings save refused', err));
}

function withOptional<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | null | undefined): T {
  const { [key]: _old, ...rest } = obj;
  return (value === null || value === undefined ? rest : { ...rest, [key]: value }) as T;
}

/** A project's title by key, for workspace names (set by workspaceItems.ts, which knows the project list). */
let projectTitle: (key: string) => string | undefined = () => undefined;
export function setProjectTitleLookup(fn: (key: string) => string | undefined): void {
  projectTitle = fn;
}

const TAB_COLORS: Color[] = ['blue', 'teal', 'green', 'yellow', 'orange', 'pink', 'purple', 'red'];

/** `workspaces` with one workspace's `activeTabId` set. */
function withWorkspaceTab(workspaces: Workspace[], id: string, activeTabId: string | null): Workspace[] {
  return workspaces.map((w) => (w.id === id && w.activeTabId !== activeTabId ? { ...w, activeTabId } : w));
}

/** The tabs of the shown workspace: the one place the Sessions tree and tab cycling filter by workspace. */
export function activeWorkspaceTabs(s: Pick<AnubisStore, 'tabs' | 'activeWorkspaceId'>): Tab[] {
  return tabsOf(s.tabs, s.activeWorkspaceId);
}

export const useAnubis = create<AnubisStore>((set, get) => ({
  loaded: false,
  home: '/',
  suggestedRoot: null,
  settings: null,
  tabs: [],
  windows: [],
  activeTabId: null,
  workspaces: [],
  activeWorkspaceId: '',
  content: 'tab',
  exited: {},
  searchOpen: {},
  activeWinId: null,
  statuses: {},
  setStatuses(statuses) {
    set({ statuses });
  },

  load() {
    loading ??= loadOnce();
    return loading;
  },

  addTab(title, color, projectKey, opts = {}) {
    const id = newId('t');
    const n = get().tabs.length;
    const workspaceId = opts.workspaceId && get().workspaces.some((w) => w.id === opts.workspaceId) ? opts.workspaceId : get().activeWorkspaceId;
    const show = workspaceId === get().activeWorkspaceId && opts.activate !== false;
    const tab: Tab = {
      id,
      title: title ?? `Tab ${n + 1}`,
      // A tab the app names itself keeps an automatic name; one made with a name (a project key) keeps that name.
      titleAuto: title === undefined,
      color: color ?? TAB_COLORS[n % TAB_COLORS.length] ?? 'blue',
      ...(projectKey ? { projectKey } : {}),
      ...(projectKey && opts.orchestrator ? { orchestrator: opts.orchestrator } : {}),
      workspaceId,
    };
    set((s) => {
      const wsTab = s.workspaces.find((w) => w.id === workspaceId)?.activeTabId;
      // A tab made in the background becomes its workspace's selected tab only when that workspace has none.
      if (!show) return { tabs: [...s.tabs, tab], workspaces: wsTab ? s.workspaces : withWorkspaceTab(s.workspaces, workspaceId, id) };
      return { tabs: [...s.tabs, tab], activeTabId: id, workspaces: withWorkspaceTab(s.workspaces, workspaceId, id) };
    });
    if (show) get().showContent('tab');
    schedulePersist();
    return id;
  },
  closeTab(tabId) {
    const gone = get().windows.filter((w) => w.tabId === tabId);
    set((s) => {
      const wsId = s.tabs.find((t) => t.id === tabId)?.workspaceId;
      const tabs = s.tabs.filter((t) => t.id !== tabId);
      // The workspace shows its last remaining tab, or none: closing its last tab leaves it empty.
      const ws = s.workspaces.find((w) => w.id === wsId);
      const wsTab = ws && ws.activeTabId === tabId ? (tabsOf(tabs, ws.id).at(-1)?.id ?? null) : (ws?.activeTabId ?? null);
      const workspaces = ws ? withWorkspaceTab(s.workspaces, ws.id, wsTab) : s.workspaces;
      const activeTabId = wsId === s.activeWorkspaceId ? wsTab : s.activeTabId;
      return { tabs, windows: s.windows.filter((w) => w.tabId !== tabId), activeTabId, workspaces };
    });
    for (const w of gone) reportRefusal(window.anubis.windows.close(w.id));
    schedulePersist();
  },
  setTabOrchestrator(tabId, orchestrator) {
    if (get().tabs.find((t) => t.id === tabId)?.orchestrator === orchestrator) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, orchestrator } : t)) }));
    schedulePersist();
  },
  renameTab(tabId, title) {
    if (get().tabs.find((t) => t.id === tabId)?.title === title) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title, titleAuto: false } : t)) }));
    schedulePersist();
  },
  setTabColor(tabId, color) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, color } : t)) }));
    schedulePersist();
  },
  setActiveTab(tabId) {
    const wsId = get().tabs.find((t) => t.id === tabId)?.workspaceId;
    if (!wsId) return;
    set((s) => ({ activeTabId: tabId, activeWorkspaceId: wsId, workspaces: withWorkspaceTab(s.workspaces, wsId, tabId) }));
    get().showContent('tab');
    schedulePersist();
  },
  showContent(content) {
    if (get().content !== content) set({ content });
  },
  closeNote(workspaceId) {
    if (!get().workspaces.find((w) => w.id === workspaceId)?.openNote) return;
    set((s) => ({ workspaces: s.workspaces.map((w) => (w.id === workspaceId ? { ...w, openNote: null } : w)) }));
    window.anubis.notes
      .setOpen(workspaceId, null)
      .then((r) => r.ok && get().applyOpenNotes(r.openNotes))
      .catch((err: unknown) => console.error('closing the note refused', err));
  },
  applyOpenNotes(openNotes) {
    set((s) => ({
      workspaces: s.workspaces.map((w) => {
        const n = openNotes[w.id];
        return n === undefined || n === w.openNote ? w : { ...w, openNote: n };
      }),
    }));
  },
  addWorkspace() {
    const id = newId('ws');
    set((s) => {
      const color = TAB_COLORS[s.workspaces.length % TAB_COLORS.length] ?? 'blue';
      const ws: Workspace = { id, title: autoWorkspaceTitle(null, s.workspaces), titleAuto: true, color, activeTabId: null, items: emptyItems(), openNote: null };
      const order = s.workspaces.some((w) => w.order !== undefined) ? { order: s.workspaces.length } : {};
      return { workspaces: [...s.workspaces, { ...ws, ...order }], activeWorkspaceId: id, activeTabId: null };
    });
    // Sent at once: main refuses a window whose new tab names a workspace it does not know yet, and IPC calls
    // arrive in order, so a shell opened right after this finds the workspace there.
    void persistNow();
    return id;
  },
  switchWorkspace(id) {
    const ws = get().workspaces.find((w) => w.id === id);
    if (!ws || id === get().activeWorkspaceId) return;
    set({ activeWorkspaceId: id, activeTabId: ws.activeTabId });
    schedulePersist();
  },
  renameWorkspace(id, title) {
    set((s) => ({ workspaces: s.workspaces.map((w) => (w.id === id ? { ...w, title, titleAuto: false } : w)) }));
    schedulePersist();
  },
  setWorkspaceColor(id, color) {
    set((s) => ({ workspaces: s.workspaces.map((w) => (w.id === id ? { ...w, color } : w)) }));
    schedulePersist();
  },
  setWorkspaceAuto(id, on) {
    set((s) => ({
      workspaces: s.workspaces.map((w) => (w.id !== id ? w : on ? { ...w, titleAuto: true, title: autoWorkspaceTitle(w, s.workspaces, projectTitle) } : { ...w, titleAuto: false })),
    }));
    schedulePersist();
  },
  deleteWorkspace(id) {
    const st = get();
    if (st.workspaces.length <= 1 || !st.workspaces.some((w) => w.id === id)) return;
    const tabIds = new Set(tabsOf(st.tabs, id).map((t) => t.id));
    const gone = st.windows.filter((w) => tabIds.has(w.tabId));
    set((s) => {
      const sorted = sortedWorkspaces(s.workspaces);
      const i = sorted.findIndex((w) => w.id === id);
      const workspaces = s.workspaces.filter((w) => w.id !== id);
      const next = s.activeWorkspaceId === id ? (sorted[i + 1] ?? sorted[i - 1])! : s.workspaces.find((w) => w.id === s.activeWorkspaceId)!;
      return {
        workspaces,
        tabs: s.tabs.filter((t) => !tabIds.has(t.id)),
        windows: s.windows.filter((w) => !tabIds.has(w.tabId)),
        activeWorkspaceId: next.id,
        activeTabId: next.activeTabId,
      };
    });
    for (const w of gone) reportRefusal(window.anubis.windows.close(w.id));
    schedulePersist();
  },
  applyWorkspaceItems(id, items) {
    set((s) => ({
      workspaces: s.workspaces.map((w) => {
        if (w.id !== id) return w;
        const next = { ...w, items };
        return w.titleAuto ? { ...next, title: autoWorkspaceTitle(next, s.workspaces, projectTitle) } : next;
      }),
    }));
    schedulePersist();
  },
  moveWorkspace(id, index) {
    set((s) => ({ workspaces: reorderWorkspaces(s.workspaces, id, index) }));
    schedulePersist();
  },
  moveTabToWorkspace(tabId, workspaceId) {
    const st = get();
    const tab = st.tabs.find((t) => t.id === tabId);
    if (!tab || tab.workspaceId === workspaceId || !st.workspaces.some((w) => w.id === workspaceId)) return;
    set((s) => {
      const from = tab.workspaceId!;
      const tabs = s.tabs.map((t) => (t.id === tabId ? { ...t, workspaceId } : t));
      const src = s.workspaces.find((w) => w.id === from);
      let workspaces = src?.activeTabId === tabId ? withWorkspaceTab(s.workspaces, from, tabsOf(tabs, from).at(-1)?.id ?? null) : s.workspaces;
      // The destination shows the moved tab next time, unless it already shows one.
      if (!workspaces.find((w) => w.id === workspaceId)?.activeTabId) workspaces = withWorkspaceTab(workspaces, workspaceId, tabId);
      const activeTabId = s.activeTabId === tabId ? (workspaces.find((w) => w.id === from)?.activeTabId ?? null) : s.activeTabId;
      return { tabs, workspaces, activeTabId };
    });
    schedulePersist();
  },
  setLayout(tabId, layout) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, layout } : t)) }));
    schedulePersist();
  },
  async addWindow(tabId, opts = {}) {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) throw new Error('no such tab');
    const { layout: _l, ...tabInfo } = tab;
    const n = get().windows.filter((w) => w.tabId === tabId).length;
    const win = await window.anubis.windows.create({
      id: opts.id ?? newId('w'),
      tab: tabInfo,
      title: opts.title ?? `shell ${n + 1}`,
      cwd: opts.cwd ?? get().home,
      ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
      ...(opts.parentWinId ? { parentWinId: opts.parentWinId } : {}),
    });
    set((s) => (s.windows.some((w) => w.id === win.id) ? {} : { windows: [...s.windows, win] }));
    return win.id;
  },
  closeWindow(winId) {
    set((s) => ({ windows: s.windows.filter((w) => w.id !== winId) }));
    reportRefusal(window.anubis.windows.close(winId));
  },
  renameWindow(winId, title) {
    if (get().windows.find((w) => w.id === winId)?.title === title) return;
    set((s) => ({ windows: s.windows.map((w) => (w.id === winId ? { ...w, title, titleAuto: false } : w)) }));
    schedulePersist();
  },
  setAutoTitle(kind, id, title) {
    const cur = kind === 'tab' ? get().tabs.find((t) => t.id === id) : get().windows.find((w) => w.id === id);
    if (!cur?.titleAuto || cur.title === title) return;
    if (kind === 'tab') set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }));
    else set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, title } : w)) }));
    schedulePersist();
  },
  setTitleAuto(kind, id, on) {
    if (kind === 'tab') set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, titleAuto: on } : t)) }));
    else set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, titleAuto: on } : w)) }));
    schedulePersist();
  },
  setWindowColor(winId, color) {
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== winId) return w;
        const { color: _old, ...rest } = w;
        return color ? { ...rest, color } : rest;
      }),
    }));
    schedulePersist();
  },
  setExited(winId, exited) {
    set((s) => ({ exited: { ...s.exited, [winId]: exited } }));
  },
  setSearchOpen(winId, open) {
    set((s) => ({ searchOpen: { ...s.searchOpen, [winId]: open } }));
  },
  setActiveWin(winId) {
    set({ activeWinId: winId });
  },
  setSettings(settings) {
    set((s) => ({ settings: uiPending && s.settings ? { ...settings, ui: s.settings.ui } : settings }));
  },
  setWinParent(winId, parentWinId) {
    set((s) => ({ windows: s.windows.map((w) => (w.id === winId ? withOptional(w, 'parentWinId', parentWinId) : w)) }));
    schedulePersist();
  },
  setWinOrder(winId, order) {
    set((s) => ({ windows: s.windows.map((w) => (w.id === winId ? withOptional(w, 'order', order) : w)) }));
    schedulePersist();
  },
  setTabOrder(tabId, order) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? withOptional(t, 'order', order) : t)) }));
    schedulePersist();
  },
  setTabCollapsed(tabId, collapsed) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? withOptional(t, 'collapsed', collapsed || null) : t)) }));
    schedulePersist();
  },
  setUi(patch, opts = {}) {
    set((s) => (s.settings ? { settings: { ...s.settings, ui: { ...s.settings.ui, ...patch } } } : {}));
    if (opts.local) uiPending = true;
    else get().commitUi();
  },
  commitUi() {
    uiPending = false;
    const ui = get().settings?.ui;
    if (ui) reportRefusal(window.anubis.settings.set({ ui }));
  },
  setProjectsSettings(patch) {
    set((s) => (s.settings ? { settings: { ...s.settings, projects: { ...s.settings.projects, ...patch } } } : {}));
    const projects = get().settings?.projects;
    if (projects) reportRefusal(window.anubis.settings.set({ projects }));
  },
  setTerminal(patch) {
    set((s) => (s.settings ? { settings: { ...s.settings, terminal: { ...s.settings.terminal, ...patch } } } : {}));
    const terminal = get().settings?.terminal;
    if (terminal) reportRefusal(window.anubis.settings.set({ terminal }));
  },
  setJiraHidden(keys) {
    const hidden = [...new Set(keys)].slice(0, 500);
    set((s) => (s.settings ? { settings: { ...s.settings, jira: { ...s.settings.jira, hidden } } } : {}));
    reportRefusal(window.anubis.jira.setSettings({ hidden }));
  },
  /** Windows main changed (launch, session-id follow): main's copy wins for title, kind, cwd and claude. */
  mergeMainWindows(mainWins) {
    const byId = new Map(mainWins.map((w) => [w.id, w]));
    set((s) => ({
      windows: s.windows.map((w) => {
        const m = byId.get(w.id);
        if (!m) return w;
        const { claude: _c, ...rest } = w;
        return { ...rest, title: m.title, kind: m.kind, cwd: m.cwd, ...(m.claude ? { claude: m.claude } : {}) };
      }),
    }));
  },
}));

async function loadOnce(): Promise<void> {
  const { getState: get, setState: set } = useAnubis;
  window.anubis.settings.onChanged((s) => get().setSettings(s));
  const st = await window.anubis.state.get();
  set({
    loaded: true,
    home: st.home,
    suggestedRoot: st.suggestedRoot,
    settings: st.settings,
    // A restart shows the note again when it was left in the Notes view.
    content: st.settings.ui.view === 'notes' ? 'note' : 'tab',
    tabs: st.tabs,
    windows: st.windows,
    activeTabId: st.activeTabId,
    workspaces: st.workspaces,
    activeWorkspaceId: st.activeWorkspaceId,
  });
  // A fresh profile starts with one tab and a shell; an emptied workspace (or profile with workspaces) stays empty.
  if (st.tabs.length === 0 && st.workspaces.length <= 1) {
    const tabId = get().addTab();
    await get().addWindow(tabId);
    await persistNow();
  }
}
