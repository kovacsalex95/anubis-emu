import type { WinStatus } from '../../shared/status';
import { useAnubis } from './store';
import { refreshWindowName } from './autoNames';
import { newId } from './ids';
import { destroy } from './terminals';
import { useUi } from './ui';
import type { SplitDirection } from '../../shared/placement';
import { dockApis, setPendingPlacement } from './dock';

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
  const st = useAnubis.getState();
  const ws = st.workspaces.find((w) => w.id === workspaceId);
  if (!ws || st.workspaces.length <= 1) return;
  const tabIds = new Set(st.tabs.filter((t) => t.workspaceId === workspaceId).map((t) => t.id));
  const wins = st.windows.filter((w) => tabIds.has(w.tabId));
  const run = () => {
    wins.forEach((w) => destroy(w.id));
    useAnubis.getState().deleteWorkspace(workspaceId);
  };
  useUi.getState().ask({
    title: `Delete workspace “${ws.title}”?`,
    body: wins.length
      ? [
          `Its ${tabIds.size} tab(s) and ${wins.length} window(s) will be closed, and their shells ended:`,
          ...wins.map((w) => {
            const s = st.statuses[w.id]?.status;
            return `• ${w.title}${isWorking(s) ? ` (${statusLabel(s)})` : ''}`;
          }),
        ]
      : [tabIds.size ? `Its ${tabIds.size} empty tab(s) will be closed.` : 'It has no tabs.'],
    actions: [{ label: 'Delete workspace', danger: true, run }],
  });
}

/**
 * Where a new shell opens when no window is its source: the shown workspace's first folder (decisions.md "Workspace
 * items"), else undefined (main's default, home).
 */
export function workspaceHome(): string | undefined {
  const st = useAnubis.getState();
  return st.workspaces.find((w) => w.id === st.activeWorkspaceId)?.items.dirs[0];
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

/**
 * A new shell window, split `right` of or `below` the focused window (dockview's active panel when
 * no window of the tab has had focus), opening in the folder that window's shell is in now. `fromWinId` (a pane
 * header's split buttons) names the window to split instead; `parentWinId` makes the new window its child in the tree.
 * Main still checks the cwd: an absolute path, and a directory when the shell opens (else home).
 */
export async function newShellWindow(tabId?: string, direction: SplitDirection = 'right', fromWinId?: string, parentWinId?: string): Promise<string | null> {
  const st = useAnubis.getState();
  let target = tabId ?? st.windows.find((w) => w.id === fromWinId)?.tabId ?? st.activeTabId;
  if (!target) target = st.addTab();
  const inTab = (id: string | null | undefined) => st.windows.find((w) => w.id === id && w.tabId === target);
  const focused = inTab(fromWinId)?.id ?? inTab(st.activeWinId)?.id ?? null;
  const from = inTab(focused) ?? inTab(dockApis.get(target)?.activePanel?.id);
  const id = newId('w');
  setPendingPlacement(id, direction, focused);
  try {
    const cwd = from ? await liveCwd(from.id) : workspaceHome();
    return await useAnubis.getState().addWindow(target, { id, ...(cwd ? { cwd } : {}), ...(parentWinId ? { parentWinId } : {}) });
  } catch (err) {
    console.error('new window refused', err);
    return null;
  }
}

/**
 * New tab: a tab with one shell, in the live folder of the window focused when it was asked for; with none, the
 * active tab's active window; else the shown workspace's first folder; else home.
 */
export async function newTabWithShell(): Promise<string | null> {
  const st = useAnubis.getState();
  const active = st.activeTabId ? dockApis.get(st.activeTabId)?.activePanel?.id : undefined;
  // Only a window of the shown workspace counts as "focused": one left focused in another workspace does not.
  const shownTabs = new Set(st.tabs.filter((t) => t.workspaceId === st.activeWorkspaceId).map((t) => t.id));
  const focused = st.windows.find((w) => w.id === st.activeWinId && shownTabs.has(w.tabId));
  const from = focused ?? st.windows.find((w) => w.id === active && w.tabId === st.activeTabId);
  const cwd = from ? await liveCwd(from.id) : workspaceHome();
  const tabId = useAnubis.getState().addTab();
  try {
    return await useAnubis.getState().addWindow(tabId, cwd ? { cwd } : {});
  } catch (err) {
    console.error('new window refused', err);
    return null;
  }
}
