import { useEffect } from 'react';
import type { LiveFolder } from '../../shared/api';
import { claudeName, shellName, tabName } from '../../shared/autoName';
import { readLiveFolders } from './liveFolders';
import { useAnubis } from './store';

/**
 * Keeps automatic names up to date (decisions.md "Automatic names"). Only on events: a shell opens, a new shell or
 * tab is made from a window, a pane gets focus, its folder changes, and a slow re-check of the visible tab (both
 * from the pane folders' poll, `panePoll.ts`). Never while that title's rename field is open, and never for a title
 * the user renamed.
 */

/** Titles whose rename field is open (`tab:<id>`, `win:<id>`). */
const renaming = new Set<string>();

/** Marks a title's rename field open while `editing` is true (PaneHeader, the Sessions tree rows). */
export function useRenaming(kind: 'tab' | 'win', id: string, editing: boolean): void {
  useEffect(() => {
    if (!editing) return;
    const key = `${kind}:${id}`;
    renaming.add(key);
    return () => {
      renaming.delete(key);
    };
  }, [kind, id, editing]);
}

function apply(kind: 'tab' | 'win', id: string, title: string | null): void {
  if (!title || renaming.has(`${kind}:${id}`)) return;
  useAnubis.getState().setAutoTitle(kind, id, title);
}

/** Recomputes the tab's name from its windows (their stored folders, which `refreshWindowName` keeps current). */
export function refreshTabName(tabId: string): void {
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.id === tabId);
  if (!tab?.titleAuto) return;
  const wins = st.windows
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => w.tabId === tabId)
    .sort((a, b) => (a.w.order ?? a.i) - (b.w.order ?? b.i) || a.i - b.i)
    .map(({ w }) => ({ kind: w.kind, title: w.title, cwd: w.cwd, projectKey: w.projectKey }));
  apply('tab', tabId, tabName({ windows: wins, home: st.home }));
}

/**
 * Recomputes the window's name (a shell: from its accepted folder and the branch there), then its tab's. `known` is
 * the folder the poll has just read, so no second read is made.
 */
export async function refreshWindowName(winId: string, known?: LiveFolder): Promise<void> {
  const st = useAnubis.getState();
  const win = st.windows.find((w) => w.id === winId);
  if (!win) return;
  const tabAuto = !!st.tabs.find((t) => t.id === win.tabId)?.titleAuto;
  if (win.kind === 'claude') {
    if (win.titleAuto) apply('win', winId, claudeName({ sessionName: win.claude?.name ?? null, projectKey: win.projectKey ?? null }));
  } else if (win.titleAuto || tabAuto) {
    const folder = known ?? (await readLiveFolders([winId]))[winId];
    if (!folder) return; // the window is gone
    let branch: string | null;
    try {
      branch = await window.anubis.windows.branch(winId);
    } catch {
      return;
    }
    if (useAnubis.getState().windows.find((w) => w.id === winId)?.titleAuto) apply('win', winId, shellName({ cwd: folder.accepted, branch, home: useAnubis.getState().home }));
  }
  refreshTabName(win.tabId);
}

/** After the "Automatic name" checkbox is ticked: the name is recomputed at once. */
export function refreshNow(kind: 'tab' | 'win', id: string): void {
  if (kind === 'win') {
    void refreshWindowName(id);
    return;
  }
  const wins = useAnubis.getState().windows.filter((w) => w.tabId === id);
  if (wins.length === 0) refreshTabName(id);
  for (const w of wins) void refreshWindowName(w.id);
}

/**
 * The visible tab's automatic names after a poll of its folders: a shell whose folder changed is renamed at once; on
 * a `full` tick every automatic shell is (its branch may have changed without a `cd`).
 */
export function recheckNames(tabId: string, folders: Record<string, LiveFolder>, before: ReadonlyMap<string, string>, full: boolean): void {
  const st = useAnubis.getState();
  const tabAuto = !!st.tabs.find((t) => t.id === tabId)?.titleAuto;
  const wins = st.windows.filter((w) => w.tabId === tabId && w.kind === 'shell' && (w.titleAuto || tabAuto) && folders[w.id]);
  const due = wins.filter((w) => full || before.get(w.id) !== folders[w.id]!.accepted);
  if (wins.length === 0 || (full && due.length === 0)) refreshTabName(tabId);
  for (const w of due) void refreshWindowName(w.id, folders[w.id]);
}
