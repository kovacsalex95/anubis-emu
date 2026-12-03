import { create } from 'zustand';
import type { Color, ProjectsSettings, Settings, Tab, UiSettings, Win } from '../../shared/state';
import type { StatusMap } from '../../shared/status';
import { newId } from './ids';

type AnubisStore = {
  loaded: boolean;
  home: string;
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
  closeTab(tabId: string): void;
  renameTab(tabId: string, title: string): void;
  setTabColor(tabId: string, color: Color): void;
  setActiveTab(tabId: string): void;
  setLayout(tabId: string, layout: unknown): void;
  addWindow(tabId: string, opts?: { title?: string; cwd?: string; projectKey?: string }): string;
  closeWindow(winId: string): void;
  renameWindow(winId: string, title: string): void;
  setWindowColor(winId: string, color: Color | undefined): void;
  setExited(winId: string, exited: boolean): void;
  setSearchOpen(winId: string, open: boolean): void;
  setActiveWin(winId: string | null): void;
  setSettings(settings: Settings): void;
  mergeMainWindows(windows: Win[]): void;

  // For the Sessions tree and the views. Layout-like fields are saved with the layout.
  /** Sets or clears a window's parent. Main drops a parent that is missing, in another tab, or makes a cycle. */
  setWinParent(winId: string, parentWinId: string | null): void;
  setWinOrder(winId: string, order: number | null): void;
  setTabOrder(tabId: string, order: number | null): void;
  setTabCollapsed(tabId: string, collapsed: boolean): void;
  /** `settings.ui` (view, sidebar, collapsed groups): applied at once, saved to main after 300 ms. */
  setUi(patch: Partial<UiSettings>): void;
  /** `settings.projects` (the Projects view's filters). */
  setProjectsSettings(patch: Partial<ProjectsSettings>): void;
  /** `settings.jira.hidden` (the Jira view): the whole list, at most 500 issue keys. */
  setJiraHidden(keys: string[]): void;
};

let loading: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastSave: Promise<void> = Promise.resolve();

function snapshot(s: AnubisStore) {
  return {
    tabs: s.tabs,
    windows: s.windows.map(({ claude: _c, ...w }) => w),
    activeTabId: s.activeTabId,
  };
}

/** Saves now; resolves when main has the new state (needed before a new window's shell opens). */
export function persistNow(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const s = useAnubis.getState();
  if (!s.loaded) return lastSave;
  lastSave = window.anubis.state.save(snapshot(s)).catch((err: unknown) => {
    console.error('state save refused', err);
  });
  return lastSave;
}

export function whenSaved(): Promise<void> {
  return lastSave;
}

/** One debounce per settings part: the page owns `ui`, `projects` and `jira.hidden`, main stores them. */
const settingsTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleSettings(part: 'ui' | 'projects' | 'jiraHidden'): void {
  const t = settingsTimers.get(part);
  if (t) clearTimeout(t);
  settingsTimers.set(
    part,
    setTimeout(() => {
      settingsTimers.delete(part);
      const st = useAnubis.getState().settings;
      if (!st) return;
      const done =
        part === 'ui'
          ? window.anubis.settings.set({ ui: st.ui })
          : part === 'projects'
            ? window.anubis.settings.set({ projects: st.projects })
            : window.anubis.jira.setSettings({ hidden: st.jira.hidden });
      done.catch((err: unknown) => console.error('settings save refused', err));
    }, 300),
  );
}

function withOptional<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | null | undefined): T {
  const { [key]: _old, ...rest } = obj;
  return (value === null || value === undefined ? rest : { ...rest, [key]: value }) as T;
}

function schedulePersist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void persistNow(), 300);
}

const TAB_COLORS: Color[] = ['blue', 'teal', 'green', 'yellow', 'orange', 'pink', 'purple', 'red'];

export const useAnubis = create<AnubisStore>((set, get) => ({
  loaded: false,
  home: '/',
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
      color: color ?? TAB_COLORS[n % TAB_COLORS.length] ?? 'blue',
      ...(projectKey ? { projectKey } : {}),
    };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
    schedulePersist();
    return id;
  },
  closeTab(tabId) {
    set((s) => {
      const tabs = s.tabs.filter((t) => t.id !== tabId);
      const activeTabId = s.activeTabId === tabId ? (tabs[tabs.length - 1]?.id ?? null) : s.activeTabId;
      return { tabs, windows: s.windows.filter((w) => w.tabId !== tabId), activeTabId };
    });
    schedulePersist();
  },
  renameTab(tabId, title) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)) }));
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
  addWindow(tabId, opts) {
    const id = newId('w');
    const n = get().windows.filter((w) => w.tabId === tabId).length;
    const win: Win = {
      id,
      tabId,
      title: opts?.title ?? `shell ${n + 1}`,
      kind: 'shell',
      cwd: opts?.cwd ?? get().home,
      ...(opts?.projectKey ? { projectKey: opts.projectKey } : {}),
    };
    set((s) => ({ windows: [...s.windows, win] }));
    void persistNow();
    return id;
  },
  closeWindow(winId) {
    set((s) => ({ windows: s.windows.filter((w) => w.id !== winId) }));
    schedulePersist();
  },
  renameWindow(winId, title) {
    set((s) => ({ windows: s.windows.map((w) => (w.id === winId ? { ...w, title } : w)) }));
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
    // The page owns ui, projects and jira.hidden: an answer from main (e.g. Settings' Save) does not undo a
    // change of them still waiting in its debounce.
    set((s) => ({
      settings: s.settings
        ? { ...settings, ui: s.settings.ui, projects: s.settings.projects, jira: { ...settings.jira, hidden: s.settings.jira.hidden } }
        : settings,
    }));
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
  setUi(patch) {
    set((s) => (s.settings ? { settings: { ...s.settings, ui: { ...s.settings.ui, ...patch } } } : {}));
    scheduleSettings('ui');
  },
  setProjectsSettings(patch) {
    set((s) => (s.settings ? { settings: { ...s.settings, projects: { ...s.settings.projects, ...patch } } } : {}));
    scheduleSettings('projects');
  },
  setJiraHidden(keys) {
    const hidden = [...new Set(keys)].slice(0, 500);
    set((s) => (s.settings ? { settings: { ...s.settings, jira: { ...s.settings.jira, hidden } } } : {}));
    scheduleSettings('jiraHidden');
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
  const st = await window.anubis.state.get();
  set({
    loaded: true,
    home: st.home,
    settings: st.settings,
    tabs: st.tabs,
    windows: st.windows,
    activeTabId: st.activeTabId ?? st.tabs[0]?.id ?? null,
  });
  if (st.tabs.length === 0) {
    const tabId = get().addTab('Main');
    get().addWindow(tabId);
    await persistNow();
  }
}
