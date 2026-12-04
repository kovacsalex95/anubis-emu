import type { ShortcutId } from '../../shared/shortcuts';
import { sortedTabs } from '../../shared/sessionsTree';
import { zoomedSize, type View } from '../../shared/state';
import { newShellWindow, newTabWithShell } from './actions';
import { showView, toggleSidebar } from './components/shell/shellActions';
import { revealWindow } from './components/TabView';
import { keyLabel } from './platform';
import { resumableInTab, resumeAllInTab } from './resume';
import { useAnubis } from './store';
import { useUi } from './ui';

/** Shows the next (or previous) tab, in the order the Sessions tree shows them. */
function cycleTab(step: 1 | -1): void {
  const st = useAnubis.getState();
  const tabs = sortedTabs(st.tabs);
  if (tabs.length === 0) return;
  const i = tabs.findIndex((t) => t.id === st.activeTabId);
  const next = tabs[(i + step + tabs.length) % tabs.length];
  if (next) st.setActiveTab(next.id);
}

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
  splitRight: () => void newShellWindow(undefined, 'right'),
  splitDown: () => void newShellWindow(undefined, 'below'),
  toggleSidebar,
  view1: view('sessions'),
  view2: view('projects'),
  view3: view('jira'),
  nextTab: () => cycleTab(1),
  prevTab: () => cycleTab(-1),
  zoomIn: () => zoom(1),
  zoomOut: () => zoom(-1),
  zoomReset: () => zoom(0),
  palette: () => useUi.getState().openDialog('palette'),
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
    { id: 'newTab', label: 'New tab', run: () => void newTabWithShell() },
    { id: 'view1', label: 'View: Sessions', ...k('view1') },
    { id: 'view2', label: 'View: Projects', ...k('view2') },
    { id: 'view3', label: 'View: Jira', ...k('view3') },
    { id: 'toggleSidebar', label: 'Toggle the sidebar', ...k('toggleSidebar') },
    { id: 'nextTab', label: 'Next tab', ...k('nextTab') },
    { id: 'prevTab', label: 'Previous tab', ...k('prevTab') },
    { id: 'zoomIn', label: 'Terminal: zoom in', ...k('zoomIn') },
    { id: 'zoomOut', label: 'Terminal: zoom out', ...k('zoomOut') },
    { id: 'zoomReset', label: 'Terminal: reset zoom', ...k('zoomReset') },
    { id: 'settings', label: 'Settings', run: () => useUi.getState().openSettings() },
    { id: 'rescan', label: 'Look for ready jobs now', run: () => void window.anubis.sessions.rescan() },
  ];
  if (resumableCount() > 0) actions.push({ id: 'resumeAll', label: 'Resume all Claude sessions', run: () => void resumeEverything() });
  const windows = st.windows.map((w) => ({ id: `focus:${w.id}`, label: `Focus: ${w.title}`, hint: tabTitle.get(w.tabId), run: () => revealWindow(w.id) }));
  return [...actions, ...windows];
}
