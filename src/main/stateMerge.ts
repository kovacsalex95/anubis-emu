import { suggestedRoot } from './roots';
import type { LayoutSave, PersistedState, PublicState, Win, WindowCreate } from '../shared/state';

/**
 * Who owns what in state.json:
 * - main creates and removes windows (`createWindow`, `closeWindow`) and owns `cwd`, `kind` and `claude`
 *   (set by the launcher and the status engine), so the page can never invent a session id, turn a shell into a
 *   Claude window, or open a shell somewhere main did not agree to;
 * - the page owns tabs (and their dockview layout), and each window's title, colour, tab, parent and order, sent as
 *   layout saves.
 */

/**
 * Applies a layout save. Tabs are the page's list. Windows: a window main knows takes the page's fields when the save
 * has it, and stays as it is when the save does not (a save sent before a window was created must not remove it);
 * windows main does not know are ignored; a window whose tab is gone is removed (the page closes those shells).
 */
export function mergeLayout(current: PersistedState, save: LayoutSave): PersistedState {
  const tabIds = new Set<string>();
  const tabs = save.tabs.filter((t) => (tabIds.has(t.id) ? false : (tabIds.add(t.id), true)));
  const fromPage = new Map<string, LayoutSave['windows'][number]>();
  for (const w of save.windows) if (!fromPage.has(w.id)) fromPage.set(w.id, w);
  const windows: Win[] = [];
  for (const prev of current.windows) {
    const w = fromPage.get(prev.id);
    const merged: Win = w
      ? {
          id: prev.id,
          tabId: w.tabId,
          title: w.title,
          ...(w.titleAuto !== undefined ? { titleAuto: w.titleAuto } : prev.titleAuto !== undefined ? { titleAuto: prev.titleAuto } : {}),
          cwd: prev.cwd,
          kind: prev.kind,
          ...(w.color ? { color: w.color } : {}),
          ...(w.projectKey ?? prev.projectKey ? { projectKey: w.projectKey ?? prev.projectKey } : {}),
          ...(prev.claude ? { claude: prev.claude } : {}),
          ...(w.parentWinId ? { parentWinId: w.parentWinId } : {}),
          ...(w.order !== undefined ? { order: w.order } : {}),
        }
      : { ...prev };
    if (tabIds.has(merged.tabId)) windows.push(merged);
  }
  validParents(windows);
  const activeTabId = save.activeTabId && tabIds.has(save.activeTabId) ? save.activeTabId : (tabs[0]?.id ?? null);
  return { ...current, tabs, windows, activeTabId };
}

export type CreateResult = { ok: true; state: PersistedState; win: Win } | { ok: false; error: 'exists' | 'tab' };

/**
 * A new shell window. Its tab is added when main does not have it yet (the page made it a moment ago). `cwd` falls
 * back to `home` when it is not absolute; the shell itself falls back to home when the folder is missing.
 */
export function createWindow(current: PersistedState, req: WindowCreate, home: string): CreateResult {
  if (current.windows.some((w) => w.id === req.id)) return { ok: false, error: 'exists' };
  const hasTab = current.tabs.some((t) => t.id === req.tab.id);
  const tabs = hasTab ? current.tabs : [...current.tabs, req.tab];
  const win: Win = {
    id: req.id,
    tabId: req.tab.id,
    title: req.title,
    // New shells start with an automatic name (decisions.md "Automatic names").
    titleAuto: true,
    kind: 'shell',
    cwd: req.cwd.startsWith('/') ? req.cwd : home,
    ...(req.projectKey ? { projectKey: req.projectKey } : {}),
    ...(req.parentWinId ? { parentWinId: req.parentWinId } : {}),
  };
  const windows = [...current.windows, win];
  validParents(windows);
  return { ok: true, state: { ...current, tabs, windows, activeTabId: current.activeTabId ?? req.tab.id }, win: windows[windows.length - 1]! };
}

/** Main's own update of a window's folder (its shell's live folder), so a restart reopens the shell there. */
export function setWindowCwd(current: PersistedState, winId: string, cwd: string): PersistedState {
  if (!current.windows.some((w) => w.id === winId && w.cwd !== cwd)) return current;
  return { ...current, windows: current.windows.map((w) => (w.id === winId ? { ...w, cwd } : w)) };
}

/** Removes a window; its children lose their parent link. */
export function closeWindow(current: PersistedState, winId: string): PersistedState {
  return {
    ...current,
    windows: current.windows
      .filter((w) => w.id !== winId)
      .map((w) => {
        if (w.parentWinId !== winId) return w;
        const { parentWinId: _p, ...rest } = w;
        return rest;
      }),
  };
}

export function publicState(s: PersistedState, home: string): PublicState {
  return { tabs: s.tabs, windows: s.windows, activeTabId: s.activeTabId, settings: s.settings, home, suggestedRoot: suggestedRoot(home, s.settings.workspaceRoots) };
}

/**
 * A window keeps `parentWinId` only when the parent exists, is in the same tab, is not itself, and
 * following parents up from it never comes back to it. Anything else is dropped (in place), so the page can never
 * save a tree main would have to guess about. Windows are checked in order; dropping one link breaks its cycle for
 * the windows after it.
 */
export function validParents(windows: Win[]): void {
  const byId = new Map(windows.map((w) => [w.id, w]));
  for (const w of windows) {
    if (w.parentWinId === undefined) continue;
    const parent = byId.get(w.parentWinId);
    let ok = !!parent && parent.tabId === w.tabId;
    const seen = new Set<string>();
    for (let p = parent; ok && p && !seen.has(p.id); p = p.parentWinId ? byId.get(p.parentWinId) : undefined) {
      if (p.id === w.id) ok = false;
      seen.add(p.id);
    }
    if (!ok) delete w.parentWinId;
  }
}
