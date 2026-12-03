import type { LayoutSave, PersistedState, PublicState, Win } from '../shared/state';

/**
 * Applies a layout save from the page. The page owns tabs, layout, names and colours.
 * Main owns `kind` and `claude` (set by the launcher and the status engine): they are kept
 * from main's copy, so the page can never invent a session id or turn a shell into a Claude window.
 */
export function mergeLayout(current: PersistedState, save: LayoutSave): PersistedState {
  const tabIds = new Set<string>();
  const tabs = save.tabs.filter((t) => (tabIds.has(t.id) ? false : (tabIds.add(t.id), true)));
  const known = new Map(current.windows.map((w) => [w.id, w]));
  const seen = new Set<string>();
  const windows: Win[] = [];
  for (const w of save.windows) {
    if (seen.has(w.id) || !tabIds.has(w.tabId)) continue;
    seen.add(w.id);
    const prev = known.get(w.id);
    const merged: Win = {
      id: w.id,
      tabId: w.tabId,
      title: w.title,
      cwd: prev?.cwd ?? w.cwd,
      kind: prev?.kind ?? 'shell',
      ...(w.color ? { color: w.color } : {}),
      ...(w.projectKey ?? prev?.projectKey ? { projectKey: w.projectKey ?? prev?.projectKey } : {}),
      ...(prev?.claude ? { claude: prev.claude } : {}),
      ...(w.parentWinId ? { parentWinId: w.parentWinId } : {}),
      ...(w.order !== undefined ? { order: w.order } : {}),
    };
    windows.push(merged);
  }
  validParents(windows);
  const activeTabId = save.activeTabId && tabIds.has(save.activeTabId) ? save.activeTabId : (tabs[0]?.id ?? null);
  return { ...current, tabs, windows, activeTabId };
}

export function publicState(s: PersistedState, home: string): PublicState {
  return { tabs: s.tabs, windows: s.windows, activeTabId: s.activeTabId, settings: s.settings, home };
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
