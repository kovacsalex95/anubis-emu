import type { WinStatus } from '../../shared/status';
import { useAnubis } from './store';
import { refreshWindowName } from './autoNames';
import { newId } from './ids';
import { destroy } from './terminals';
import { useUi } from './ui';
import type { SplitDirection } from '../../shared/placement';
import { dockApis, setPendingPlacement } from './dock';
import { noteCount } from './notes';

export function closeWindowNow(winId: string): void {
  destroy(winId);
  useAnubis.getState().closeWindow(winId);
}

/** Statuses that make closing (or quitting) ask first. */
export function isWorking(status: WinStatus | undefined): boolean {
  return status === 'busy' || status === 'needs-you';
}

function statusLabel(status: WinStatus | undefined): string {
  return status === 'needs-you' ? 'needs you' : (status ?? '');
}

/** Closing a window ends its shell (SIGHUP). A busy or needs-you window asks first. */
export function closeWindowAsked(winId: string): void {
  const st = useAnubis.getState();
  const win = st.windows.find((w) => w.id === winId);
  const status = st.statuses[winId]?.status;
  if (!win || !isWorking(status)) return closeWindowNow(winId);
  useUi.getState().ask({
    title: `Close “${win.title}”?`,
    body: [`This session ${status === 'busy' ? 'is working' : 'is waiting for you'}. Closing ends its shell; the session can be resumed later only from Claude Code itself (claude --resume).`],
    actions: [{ label: 'Close window', danger: true, run: () => closeWindowNow(winId) }],
  });
}

export function closeTabAsked(tabId: string): void {
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.id === tabId);
  const wins = st.windows.filter((w) => w.tabId === tabId);
  const run = () => {
    wins.forEach((w) => destroy(w.id));
    useAnubis.getState().closeTab(tabId);
  };
  if (wins.length === 0) return run();
  useUi.getState().ask({
    title: `Close tab “${tab?.title ?? ''}”?`,
    body: [
      `Its ${wins.length} window(s) and their shells will be closed:`,
      ...wins.map((w) => {
        const s = st.statuses[w.id]?.status;
        return `• ${w.title}${isWorking(s) ? ` (${statusLabel(s)})` : ''}`;
      }),
    ],
    actions: [{ label: 'Close tab', danger: true, run }],
  });
}

/**
 * Deleting a workspace ends every shell in it, like closing each of its tabs, so it always asks first, listing what
 * will close. The last workspace cannot be deleted.
 */
export function deleteWorkspaceAsked(workspaceId: string): void {
  const st0 = useAnubis.getState();
  if (!st0.workspaces.some((w) => w.id === workspaceId) || st0.workspaces.length <= 1) return;
  // Its notes go to the trash with it (main does that when the workspace leaves its state), so it says how many.
  void noteCount(workspaceId).then((notes) => {
    const st = useAnubis.getState();
    const ws = st.workspaces.find((w) => w.id === workspaceId);
    if (!ws || st.workspaces.length <= 1) return;
    const tabIds = new Set(st.tabs.filter((t) => t.workspaceId === workspaceId).map((t) => t.id));
    const wins = st.windows.filter((w) => tabIds.has(w.tabId));
    const run = () => {
      wins.forEach((w) => destroy(w.id));
      useAnubis.getState().deleteWorkspace(workspaceId);
    };
    const noteLine = notes ? [`Its ${notes === 1 ? 'note goes' : `${notes} notes go`} to the trash.`] : [];
    useUi.getState().ask({
      title: `Delete workspace “${ws.title}”?`,
      body: wins.length
        ? [
            `Its ${tabIds.size} tab(s) and ${wins.length} window(s) will be closed, and their shells ended:`,
            ...wins.map((w) => {
              const s = st.statuses[w.id]?.status;
              return `• ${w.title}${isWorking(s) ? ` (${statusLabel(s)})` : ''}`;
            }),
            ...noteLine,
          ]
        : [tabIds.size ? `Its ${tabIds.size} empty tab(s) will be closed.` : 'It has no tabs.', ...noteLine],
      actions: [{ label: 'Delete workspace', danger: true, run }],
    });
  });
}


/**
 * The folder `winId`'s shell is in now, from main (which checks it and stores it as the window's folder); the
 * stored folder when the shell is gone or main refuses (decisions.md "New shells open in the live folder").
 */
export async function liveCwd(winId: string): Promise<string | undefined> {
  const stored = () => useAnubis.getState().windows.find((w) => w.id === winId)?.cwd;
  try {
    const cwd = await window.anubis.windows.liveCwd(winId);
    useAnubis.setState((s) => ({ windows: s.windows.map((w) => (w.id === winId && w.cwd !== cwd ? { ...w, cwd } : w)) }));
    // A new shell or tab is made from this window: a moment to bring its automatic name up to date.
    void refreshWindowName(winId);
    return cwd;
  } catch {
    return stored();
  }
}

/** The window a new shell or tab is made from (the focused one in the target tab, else dockview's active panel). */
function sourceWindow(target: string, fromWinId?: string): { focused: string | null; from: string | undefined } {
  const st = useAnubis.getState();
  const inTab = (id: string | null | undefined) => st.windows.find((w) => w.id === id && w.tabId === target);
  const focused = inTab(fromWinId)?.id ?? inTab(st.activeWinId)?.id ?? null;
  return { focused, from: (inTab(focused) ?? inTab(dockApis.get(target)?.activePanel?.id))?.id };
}

/**
 * A new shell (decisions.md "New shells start with a folder picker"): a folder picker pane, split `right` of or
 * `below` the focused window (or `fromWinId`), where the shell will be. Nothing runs until a folder is picked
 * (`pickPaneFolder`); the picker preselects the source window's live folder. Returns the pane's id.
 */
export function newShellPane(tabId?: string, direction: SplitDirection = 'right', fromWinId?: string, parentWinId?: string): string {
  const st = useAnubis.getState();
  let target = tabId ?? st.windows.find((w) => w.id === fromWinId)?.tabId ?? st.activeTabId;
  const madeTab = !target;
  if (!target) target = st.addTab();
  // A new shell in the shown tab is something to see: a note shown in its place gives way.
  else if (target === st.activeTabId) st.closeNote(st.activeWorkspaceId);
  const { focused, from } = sourceWindow(target, fromWinId);
  const id = newId('w');
  setPendingPlacement(id, direction, focused);
  useUi.getState().setPendingPane(id, { tabId: target, ...(from ? { sourceWinId: from } : {}), ...(parentWinId ? { parentWinId } : {}), ...(madeTab ? { madeTab } : {}) });
  return id;
}

/** New tab: a tab with one folder picker pane, its source the window focused in the shown workspace. */
export function newTabWithPicker(): string {
  const st = useAnubis.getState();
  const active = st.activeTabId ? dockApis.get(st.activeTabId)?.activePanel?.id : undefined;
  const shownTabs = new Set(st.tabs.filter((t) => t.workspaceId === st.activeWorkspaceId).map((t) => t.id));
  const from = st.windows.find((w) => w.id === st.activeWinId && shownTabs.has(w.tabId)) ?? st.windows.find((w) => w.id === active && w.tabId === st.activeTabId);
  const tabId = st.addTab();
  const id = newId('w');
  useUi.getState().setPendingPane(id, { tabId, ...(from ? { sourceWinId: from.id } : {}), madeTab: true });
  return id;
}

/**
 * The picker's choice: the pane becomes a shell in `cwd`, in the same place (the window takes the pane's id, so the
 * panel stays and only its content changes). Null when done, else why not.
 */
export async function pickPaneFolder(paneId: string, cwd: string): Promise<string | null> {
  const pane = useUi.getState().pendingPanes[paneId];
  if (!pane) return 'This pane is gone.';
  try {
    await useAnubis.getState().addWindow(pane.tabId, { id: paneId, cwd, ...(pane.parentWinId ? { parentWinId: pane.parentWinId } : {}) });
  } catch (err) {
    console.error('new window refused', err);
    return 'The shell could not be opened here.';
  }
  // Only now: the window holds the panel, so it is never without one.
  useUi.getState().setPendingPane(paneId, null);
  return null;
}

/** Escape or ×: the picker goes and nothing was started; a tab New tab made for it goes too while still empty. */
export function cancelPane(paneId: string): void {
  const pane = useUi.getState().pendingPanes[paneId];
  if (!pane) return;
  useUi.getState().setPendingPane(paneId, null);
  const st = useAnubis.getState();
  const others = Object.values(useUi.getState().pendingPanes).some((p) => p.tabId === pane.tabId);
  if (pane.madeTab && !others && !st.windows.some((w) => w.tabId === pane.tabId)) st.closeTab(pane.tabId);
}

