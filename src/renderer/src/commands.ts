import type { ShortcutId } from '../../shared/shortcuts';
import { sortedTabs } from '../../shared/sessionsTree';
import { zoomedSize, type View } from '../../shared/state';
import { newShellPane, newTabWithPicker } from './actions';
import { showView, toggleSidebar } from './components/shell/shellActions';
import { revealWindow } from './components/TabView';
import { keyLabel } from './platform';
import { resumableInTab, resumeAllInTab } from './resume';
import { activeWorkspaceTabs, useAnubis } from './store';
import { nthWorkspace, sortedWorkspaces, stepWorkspace } from '../../shared/workspaces';
import { useUi } from './ui';
import { removeItem } from './workspaceItems';
import { newScratch } from './notes';

/** Shows the next (or previous) tab of the shown workspace, in the order the Sessions tree shows them. */
function cycleTab(step: 1 | -1): void {
  const st = useAnubis.getState();
  const tabs = sortedTabs(activeWorkspaceTabs(st));
  if (tabs.length === 0) return;
  const i = tabs.findIndex((t) => t.id === st.activeTabId);
  const next = tabs[(i + step + tabs.length) % tabs.length];
  if (next) st.setActiveTab(next.id);
}

function cycleWorkspace(step: 1 | -1): void {
  const st = useAnubis.getState();
  const id = stepWorkspace(st.workspaces, st.activeWorkspaceId, step);
  if (id) st.switchWorkspace(id);
}

const jumpTo = (n: number) => () => {
  const st = useAnubis.getState();
  const id = nthWorkspace(st.workspaces, n);
  if (id) st.switchWorkspace(id);
};

function zoom(step: -1 | 0 | 1): void {
  const st = useAnubis.getState();
  const cur = st.settings?.terminal.fontSize;
  if (cur === undefined) return;
  const next = zoomedSize(cur, step);
  if (next !== cur) st.setTerminal({ fontSize: next });
}

const view = (v: View) => () => showView(v);

/** Every window that can be resumed, all tabs, in tree order. */
export function resumableCount(): number {
  return sortedTabs(useAnubis.getState().tabs).reduce((n, t) => n + resumableInTab(t.id).length, 0);
}

/** "Resume all": every tab in tree order; failures are listed in a dialog. */
export async function resumeEverything(): Promise<void> {
  const failed: string[] = [];
  for (const t of sortedTabs(useAnubis.getState().tabs)) failed.push(...(await resumeAllInTab(t.id)).failed);
  if (failed.length) useUi.getState().ask({ title: 'Some sessions were not resumed', body: failed, actions: [] });
}

/**
 * What a shortcut does when the page (not a focused terminal) runs it. Copy, paste and find act on the focused
 * terminal or input, so they are not here.
 */
export const SHORTCUT_ACTIONS: Partial<Record<ShortcutId, () => void>> = {
  newSession: () => useUi.getState().openDialog('new-session'),
  splitRight: () => void newShellPane(undefined, 'right'),
  splitDown: () => void newShellPane(undefined, 'below'),
  toggleSidebar,
  view1: view('sessions'),
  view2: view('projects'),
  view3: view('jira'),
  view4: view('workspace'),
  view5: view('notes'),
  nextTab: () => cycleTab(1),
  prevTab: () => cycleTab(-1),
  zoomIn: () => zoom(1),
  zoomOut: () => zoom(-1),
  zoomReset: () => zoom(0),
  palette: () => useUi.getState().openDialog('palette'),
  settings: () => useUi.getState().openSettings(),
  nextWorkspace: () => cycleWorkspace(1),
  prevWorkspace: () => cycleWorkspace(-1),
  workspace1: jumpTo(1),
  workspace2: jumpTo(2),
  workspace3: jumpTo(3),
  workspace4: jumpTo(4),
  workspace5: jumpTo(5),
  workspace6: jumpTo(6),
  workspace7: jumpTo(7),
  workspace8: jumpTo(8),
  workspace9: jumpTo(9),
};

export type Command = { id: string; label: string; hint?: string; run: () => void };

/** The command palette's list: actions (with their keys), then one "Focus" per window. */
export function commandList(): Command[] {
  const k = (id: ShortcutId) => ({ hint: keyLabel(id), run: SHORTCUT_ACTIONS[id]! });
  const st = useAnubis.getState();
  const tabTitle = new Map(st.tabs.map((t) => [t.id, t.title]));
  const actions: Command[] = [
    { id: 'newSession', label: 'New Claude session', ...k('newSession') },
    { id: 'splitRight', label: 'New shell: split right', ...k('splitRight') },
    { id: 'splitDown', label: 'New shell: split down', ...k('splitDown') },
    { id: 'newTab', label: 'New tab', run: () => void newTabWithPicker() },
    { id: 'view1', label: 'View: Sessions', ...k('view1') },
    { id: 'view2', label: 'View: Projects', ...k('view2') },
    { id: 'view3', label: 'View: Jira', ...k('view3') },
    { id: 'view4', label: 'View: Workspace', ...k('view4') },
    { id: 'view5', label: 'View: Notes', ...k('view5') },
    { id: 'newScratch', label: 'New scratch note', run: () => void newScratch(st.activeWorkspaceId) },
    { id: 'toggleSidebar', label: 'Toggle the sidebar', ...k('toggleSidebar') },
    { id: 'nextTab', label: 'Next tab', ...k('nextTab') },
    { id: 'prevTab', label: 'Previous tab', ...k('prevTab') },
    { id: 'newWorkspace', label: 'New workspace', run: () => void st.addWorkspace() },
    { id: 'workspaceItems', label: 'Workspace: add projects, folders, Jira issues…', run: () => useUi.getState().openItems({ workspaceId: st.activeWorkspaceId, section: 'projects' }) },
    { id: 'nextWorkspace', label: 'Next workspace', ...k('nextWorkspace') },
    { id: 'prevWorkspace', label: 'Previous workspace', ...k('prevWorkspace') },
    { id: 'zoomIn', label: 'Terminal: zoom in', ...k('zoomIn') },
    { id: 'zoomOut', label: 'Terminal: zoom out', ...k('zoomOut') },
    { id: 'zoomReset', label: 'Terminal: reset zoom', ...k('zoomReset') },
    { id: 'settings', label: 'Settings', ...k('settings') },
    { id: 'quit', label: 'Quit application', run: () => void window.anubis.app.quit() },
    { id: 'rescan', label: 'Look for ready jobs now', run: () => void window.anubis.sessions.rescan() },
  ];
  if (resumableCount() > 0) actions.push({ id: 'resumeAll', label: 'Resume all Claude sessions', run: () => void resumeEverything() });
  const workspaces = sortedWorkspaces(st.workspaces).map((w, i) => ({
    id: `workspace:${w.id}`,
    label: `Switch to workspace “${w.title}”`,
    ...(i < 9 ? { hint: keyLabel(`workspace${i + 1}` as ShortcutId) } : {}),
    run: () => useAnubis.getState().switchWorkspace(w.id),
  }));
  // Each item of the shown workspace can be removed from here (its tabs and sessions stay).
  const shown = st.workspaces.find((w) => w.id === st.activeWorkspaceId);
  const removals: Command[] = shown
    ? (['projects', 'jira', 'dirs'] as const).flatMap((kind) =>
        shown.items[kind].map((v) => ({ id: `remove-item:${kind}:${v}`, label: `Workspace: remove ${v}`, hint: shown.title, run: () => void removeItem(shown.id, kind, v) })),
      )
    : [];
  const wsTitle = new Map(st.workspaces.map((w) => [w.id, w.title]));
  const tabWs = new Map(st.tabs.map((t) => [t.id, t.workspaceId]));
  const many = st.workspaces.length > 1;
  const windows = st.windows.map((w) => {
    const tab = tabTitle.get(w.tabId);
    const ws = wsTitle.get(tabWs.get(w.tabId) ?? '');
    return { id: `focus:${w.id}`, label: `Focus: ${w.title}`, hint: many && ws ? `${ws} › ${tab ?? ''}` : tab, run: () => revealWindow(w.id) };
  });
  return [...actions, ...workspaces, ...removals, ...windows];
}
