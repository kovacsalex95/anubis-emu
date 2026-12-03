import type { GhostNode } from '../../../../shared/sessionsTree';
import { persistNow, useAnubis } from '../../store';
import { useUi } from '../../ui';
import { closeWindowNow, newShellWindow } from '../../actions';
import { setPendingPlacement } from '../../dock';
import { revealWindow } from '../../components/TabView';

/** The project's tab (by key, then by title), created when missing. */
function tabForKey(key: string): string {
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.projectKey === key) ?? st.tabs.find((t) => t.title === key);
  return tab ? tab.id : st.addTab(key, undefined, key);
}

/**
 * Launch: a worker job opens a window split right of its orchestrator (the new window's parent), in the
 * job's cwd, and main types the line (Enter is the user's). A ghost without an orchestrator, and META's own cards
 * (project-level sessions: orchestrator, planning), open in the project's tab at the top level, as before.
 */
export async function launchJob(g: GhostNode): Promise<void> {
  const st = useAnubis.getState();
  const job = g.job;
  const anchor = g.anchorWinId ? st.windows.find((w) => w.id === g.anchorWinId) : undefined;
  const parent = anchor && job.source === 'worker' ? anchor : undefined;
  const tabId = parent ? parent.tabId : job.source === 'meta' ? tabForKey(job.key) : (g.tabId ?? tabForKey(job.key));
  useAnubis.getState().setActiveTab(tabId);
  const id = useAnubis.getState().addWindow(tabId, { cwd: job.cwd, title: job.name, projectKey: job.key });
  if (parent) {
    setPendingPlacement(id, 'right', parent.id);
    useAnubis.getState().setWinParent(id, parent.id);
  }
  await persistNow();
  const res = await window.anubis.sessions.launchJob(id, job.file);
  if (!res.ok) {
    closeWindowNow(id);
    useUi.getState().ask({ title: `“${job.name || 'Ready job'}” was not launched`, body: [res.error], actions: [] });
    return;
  }
  revealWindow(id);
}

export function dismissJob(g: GhostNode): void {
  void window.anubis.sessions.dismissJob(g.job.file);
}

export function showPromptPath(g: GhostNode): void {
  const path = g.job.promptPath ?? '(none)';
  useUi.getState().ask({
    title: g.job.name || 'Ready job',
    body: [`Prompt: ${path}`, `Launch file: ${g.job.file}`, ...(g.job.note ? [`Note: ${g.job.note}`] : []), ...(g.job.error ? [`Error: ${g.job.error}`] : [])],
    actions: g.job.promptPath ? [{ label: 'Copy prompt path', run: () => void window.anubis.clipboard.write(path) }] : [],
  });
}

/** "Split as worker": a new shell split right of the orchestrator, in its cwd, with the orchestrator as parent. */
export function splitAsWorker(orchWinId: string): void {
  const id = newShellWindow(undefined, 'right', orchWinId);
  if (id) useAnubis.getState().setWinParent(id, orchWinId);
}

/** Moves a window to another tab (its pane is taken out of one dockview and added to the other; the shell stays). */
export function moveToTab(winId: string, tabId: string): void {
  useAnubis.setState((s) => ({
    windows: s.windows.map((w) => {
      if (w.id !== winId) return w;
      const { parentWinId: _p, order: _o, ...rest } = w;
      return { ...rest, tabId };
    }),
    // Children left behind keep no parent in another tab (main would drop it anyway).
  }));
  useAnubis.setState((s) => ({
    windows: s.windows.map((w) => {
      if (w.parentWinId !== winId || w.tabId === tabId) return w;
      const { parentWinId: _p, ...rest } = w;
      return rest;
    }),
  }));
  void persistNow();
}

export function moveToNewTab(winId: string): void {
  const tabId = useAnubis.getState().addTab();
  moveToTab(winId, tabId);
}

/** A drag onto an orchestrator in another tab moves the window there first. */
export function setParent(winId: string, parentWinId: string | null): void {
  const st = useAnubis.getState();
  const p = parentWinId ? st.windows.find((w) => w.id === parentWinId) : undefined;
  const w = st.windows.find((x) => x.id === winId);
  if (!w) return;
  if (p && p.tabId !== w.tabId) moveToTab(winId, p.tabId);
  useAnubis.getState().setWinParent(winId, p ? p.id : null);
}

/** Writes 0..n-1 as the manual order of a level (a drag overrides the rule order). */
export function writeOrder(ids: string[]): void {
  const st = useAnubis.getState();
  ids.forEach((id, i) => {
    if (st.windows.find((w) => w.id === id)?.order !== i) st.setWinOrder(id, i);
  });
}

export function writeTabOrder(ids: string[]): void {
  const st = useAnubis.getState();
  ids.forEach((id, i) => {
    if (st.tabs.find((t) => t.id === id)?.order !== i) st.setTabOrder(id, i);
  });
}
