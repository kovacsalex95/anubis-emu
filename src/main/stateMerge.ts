import { suggestedRoot } from './roots';
import { emptyItems, isOrchestratorOf, normalizeWorkspaces, type LayoutSave, type PersistedState, type PublicState, type Tab, type WorkspaceItems, type Win, type WindowCreate } from '../shared/state';

/**
 * Who owns what in state.json:
 * - main creates and removes windows (`createWindow`, `closeWindow`) and owns `cwd`, `kind` and `claude`
 *   (set by the launcher and the status engine), so the page can never invent a session id, turn a shell into a
 *   Claude window, or open a shell somewhere main did not agree to;
 * - the page owns workspaces, tabs (and their dockview layout), and each window's title, colour, tab, parent and
 *   order, sent as layout saves. Main keeps the workspace rules (`normalizeWorkspaces` in shared/state.ts, and
 *   `workspaceTabs` here).
 */

/**
 * Which workspace each saved tab goes to (decisions.md "Workspaces"):
 * - a workspace in the save: there;
 * - a workspace main had that the save no longer has (it was deleted): the tab goes with it, and so do its windows;
 * - an unknown workspace (or none): the tab stays where it was, or, when new, joins the active workspace.
 */
function workspaceTabs(current: PersistedState, tabs: Tab[], workspaceIds: Set<string>, activeWorkspaceId: string): Tab[] {
  const deleted = new Set(current.workspaces.map((w) => w.id).filter((id) => !workspaceIds.has(id)));
  const before = new Map(current.tabs.map((t) => [t.id, t.workspaceId]));
  const out: Tab[] = [];
  for (const t of tabs) {
    if (t.workspaceId && workspaceIds.has(t.workspaceId)) out.push(t);
    else if (t.workspaceId && deleted.has(t.workspaceId)) continue;
    else {
      const prev = before.get(t.id);
      if (prev && deleted.has(prev)) continue;
      out.push({ ...t, workspaceId: prev && workspaceIds.has(prev) ? prev : activeWorkspaceId });
    }
  }
  return out;
}

/** A tab keeps `orchestrator` only when it names an orchestrator of the tab's own project key. */
export function checkTabOrchestrator<T extends Pick<Tab, 'orchestrator' | 'projectKey'>>(t: T): T {
  if (t.orchestrator === undefined || (t.projectKey && isOrchestratorOf(t.orchestrator, t.projectKey))) return t;
  const { orchestrator: _o, ...rest } = t;
  return rest as T;
}

/**
 * Applies a layout save. Tabs are the page's list. Windows: a window main knows takes the page's fields when the save
 * has it, and stays as it is when the save does not (a save sent before a window was created must not remove it);
 * windows main does not know are ignored; a window whose tab is gone is removed (the page closes those shells).
 */
export function mergeLayout(current: PersistedState, save: LayoutSave): PersistedState {
  const workspaces = save.workspaces ?? current.workspaces;
  const workspaceIds = new Set(workspaces.map((w) => w.id));
  const wanted = save.activeWorkspaceId ?? current.activeWorkspaceId;
  const activeWorkspaceId = wanted && workspaceIds.has(wanted) ? wanted : workspaces[0]!.id;
  const unique = new Set<string>();
  const deduped = save.tabs.filter((t) => (unique.has(t.id) ? false : (unique.add(t.id), true))).map(checkTabOrchestrator);
  const tabs = workspaceTabs(current, deduped, workspaceIds, activeWorkspaceId);
  const tabIds = new Set(tabs.map((t) => t.id));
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
  // The page's selected tab becomes its workspace's selected tab (when it is one of that workspace's tabs).
  const shown = save.activeTabId ? tabs.find((t) => t.id === save.activeTabId) : undefined;
  // Items and the open note are main's (`setWorkspaceItems`, the note calls): a save never changes them, and a new
  // workspace starts with none.
  const own = new Map(current.workspaces.map((w) => [w.id, w]));
  const merged = workspaces.map((w) => ({
    ...w,
    items: own.get(w.id)?.items ?? emptyItems(),
    openNote: own.get(w.id)?.openNote ?? null,
    ...(shown && shown.workspaceId === w.id ? { activeTabId: shown.id } : {}),
  }));
  return normalizeWorkspaces({ ...current, tabs, windows, workspaces: merged, activeWorkspaceId, activeTabId: shown?.id ?? null });
}

export type CreateResult = { ok: true; state: PersistedState; win: Win } | { ok: false; error: 'exists' | 'tab' | 'workspace' };

/**
 * A new shell window. Its tab is added when main does not have it yet (the page made it a moment ago). `cwd` falls
 * back to `home` when it is not absolute; the shell itself falls back to home when the folder is missing.
 */
export function createWindow(current: PersistedState, req: WindowCreate, home: string): CreateResult {
  if (current.windows.some((w) => w.id === req.id)) return { ok: false, error: 'exists' };
  const hasTab = current.tabs.some((t) => t.id === req.tab.id);
  // A new tab joins the workspace it names, which must exist; with none named, the active one.
  const workspaceId = req.tab.workspaceId ?? current.activeWorkspaceId ?? current.workspaces[0]?.id;
  if (!hasTab && !current.workspaces.some((w) => w.id === workspaceId)) return { ok: false, error: 'workspace' };
  const tabs = hasTab ? current.tabs : [...current.tabs, checkTabOrchestrator({ ...req.tab, workspaceId })];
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
  return { ok: true, state: normalizeWorkspaces({ ...current, tabs, windows }), win: windows[windows.length - 1]! };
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
  const n = normalizeWorkspaces(s);
  return {
    tabs: n.tabs,
    windows: n.windows,
    activeTabId: n.activeTabId,
    workspaces: n.workspaces,
    activeWorkspaceId: n.activeWorkspaceId!,
    settings: n.settings,
    home,
    suggestedRoot: suggestedRoot(home, n.settings.workspaceRoots),
  };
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

/**
 * A workspace's new items (already checked: zod, and every new folder by `checkDir`). Null when main does not know
 * the workspace. Only `workspaces:setItems` changes items; layout saves keep them (decisions.md "Workspace items").
 */
export function setWorkspaceItems(current: PersistedState, workspaceId: string, items: WorkspaceItems): PersistedState | null {
  if (!current.workspaces.some((w) => w.id === workspaceId)) return null;
  return { ...current, workspaces: current.workspaces.map((w) => (w.id === workspaceId ? { ...w, items } : w)) };
}

/**
 * The open note's rules (decisions.md "Notes"). Main keeps `Workspace.openNote` naming a note that exists: a rename
 * follows it, and a move, a delete or a missing file clears it. Each returns the state unchanged when nothing applies.
 */

/** Shows a note in the workspace (or, with null, its tab again). Null when main does not know the workspace. */
export function setOpenNote(current: PersistedState, workspaceId: string, file: string | null): PersistedState | null {
  if (!current.workspaces.some((w) => w.id === workspaceId)) return null;
  return withOpenNote(current, (w) => (w.id === workspaceId ? file : w.openNote));
}

/** A note was renamed: a workspace showing it shows it under its new name. */
export function renameOpenNote(current: PersistedState, workspaceId: string, from: string, to: string): PersistedState {
  return withOpenNote(current, (w) => (w.id === workspaceId && w.openNote === from ? to : w.openNote));
}

/** A note left the workspace (moved or deleted): the workspace shows its tab again. */
export function closeOpenNote(current: PersistedState, workspaceId: string, file: string): PersistedState {
  return withOpenNote(current, (w) => (w.id === workspaceId && w.openNote === file ? null : w.openNote));
}

/** Clears every open note whose file is gone (at start, and when a list shows it missing). */
export function pruneOpenNotes(current: PersistedState, exists: (workspaceId: string, file: string) => boolean): PersistedState {
  return withOpenNote(current, (w) => (w.openNote && !exists(w.id, w.openNote) ? null : w.openNote));
}

function withOpenNote(current: PersistedState, next: (w: PersistedState['workspaces'][number]) => string | null): PersistedState {
  let changed = false;
  const workspaces = current.workspaces.map((w) => {
    const openNote = next(w);
    if (openNote === w.openNote) return w;
    changed = true;
    return { ...w, openNote };
  });
  return changed ? { ...current, workspaces } : current;
}
