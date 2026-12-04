import { create } from 'zustand';
import type { Color, ProjectsSettings, Settings, Tab, TerminalSettings, UiSettings, Win } from '../../shared/state';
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
  activeTabId: string | null;
  /** Shells that have exited (the window stays until closed or restarted). */
  exited: Record<string, boolean>;
  searchOpen: Record<string, boolean>;
  activeWinId: string | null;
  statuses: StatusMap;
  setStatuses(m: StatusMap): void;

  load(): Promise<void>;
  addTab(title?: string, color?: Color, projectKey?: string): string;
  /** Closes the tab's windows (main ends their shells) and removes the tab. */
  closeTab(tabId: string): void;
  /** The user's rename: also stops automatic names for the tab (no-op when the title is unchanged). */
  renameTab(tabId: string, title: string): void;
  setTabColor(tabId: string, color: Color): void;
  setActiveTab(tabId: string): void;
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

const TAB_COLORS: Color[] = ['blue', 'teal', 'green', 'yellow', 'orange', 'pink', 'purple', 'red'];

export const useAnubis = create<AnubisStore>((set, get) => ({
  loaded: false,
  home: '/',
  suggestedRoot: null,
  settings: null,
  tabs: [],
  windows: [],
  activeTabId: null,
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

  addTab(title, color, projectKey) {
    const id = newId('t');
    const n = get().tabs.length;
    const tab: Tab = {
      id,
      title: title ?? `Tab ${n + 1}`,
      // A tab the app names itself keeps an automatic name; one made with a name (a project key) keeps that.
      titleAuto: title === undefined,
      color: color ?? TAB_COLORS[n % TAB_COLORS.length] ?? 'blue',
      ...(projectKey ? { projectKey } : {}),
    };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
    schedulePersist();
    return id;
  },
  closeTab(tabId) {
    const gone = get().windows.filter((w) => w.tabId === tabId);
    set((s) => {
      const tabs = s.tabs.filter((t) => t.id !== tabId);
      const activeTabId = s.activeTabId === tabId ? (tabs[tabs.length - 1]?.id ?? null) : s.activeTabId;
      return { tabs, windows: s.windows.filter((w) => w.tabId !== tabId), activeTabId };
    });
    for (const w of gone) reportRefusal(window.anubis.windows.close(w.id));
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
    set({ activeTabId: tabId });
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
    tabs: st.tabs,
    windows: st.windows,
    activeTabId: st.activeTabId ?? st.tabs[0]?.id ?? null,
  });
  if (st.tabs.length === 0) {
    const tabId = get().addTab('Main');
    await get().addWindow(tabId);
    await persistNow();
  }
}
