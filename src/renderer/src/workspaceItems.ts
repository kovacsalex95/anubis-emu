import type { WorkspaceItems } from '../../shared/state';
import { followTabsPlan, orchestratorsGained, projectTabsPlan, withItem, type ItemKind } from '../../shared/workspaceItems';
import { sortedWorkspaces } from '../../shared/workspaces';
import type { MenuItem } from './components/ui/Menu';
import { useMetaView } from './meta';
import { projectList, useProjects } from './projects';
import { projectsMode } from './providers';
import { setProjectTitleLookup, useAnubis } from './store';
import { useUi } from './ui';

/**
 * A workspace's items from the page (decisions.md "Workspace items"): every change goes through main, which checks
 * and stores it; the page then shows main's answer. Removing an item never closes a tab or ends a session.
 */

/** Every project the Projects view shows, whatever its source. */
export function allProjects() {
  const st = useAnubis.getState();
  return projectList(projectsMode(st.settings), useMetaView.getState().view, useProjects.getState().list, st.windows).projects;
}

setProjectTitleLookup((key) => allProjects().find((p) => p.key === key)?.title);

/** Sends the workspace's new items to main; null when stored, else main's reason. */
export async function setItems(workspaceId: string, items: WorkspaceItems): Promise<string | null> {
  try {
    const res = await window.anubis.workspaces.setItems(workspaceId, items);
    if (!res.ok) return res.error;
    useAnubis.getState().applyWorkspaceItems(workspaceId, res.items);
    return null;
  } catch (err) {
    console.error('workspace items refused', err);
    return 'Not saved.';
  }
}

function itemsOf(workspaceId: string): WorkspaceItems | null {
  return useAnubis.getState().workspaces.find((w) => w.id === workspaceId)?.items ?? null;
}

/** Adds one item (a project also opens its tabs here); null when done, else the reason. */
export async function addItem(workspaceId: string, kind: ItemKind, value: string): Promise<string | null> {
  const cur = itemsOf(workspaceId);
  if (!cur) return 'That workspace is gone.';
  if (cur[kind].includes(value)) return null;
  const err = await setItems(workspaceId, withItem(cur, kind, value, true));
  if (!err && kind === 'projects') openProjectTabs(workspaceId, value);
  return err;
}

/** Removes one item. Its tabs and sessions stay. */
export async function removeItem(workspaceId: string, kind: ItemKind, value: string): Promise<string | null> {
  const cur = itemsOf(workspaceId);
  if (!cur?.[kind].includes(value)) return null;
  return setItems(workspaceId, withItem(cur, kind, value, false));
}

/**
 * A project added to a workspace: one tab per orchestrator there (`projectTabsPlan`). An orchestrator's tab from
 * another workspace moves here when that workspace does not list the project; else a new tab is made, which shows
 * the project's main button (Start or Continue) until a window opens in it.
 */
export function openProjectTabs(workspaceId: string, key: string): void {
  const st = useAnubis.getState();
  const p = allProjects().find((x) => x.key === key);
  const plan = projectTabsPlan({
    key,
    orchestrators: (p?.orchestrators ?? []).map((o) => o.sessionName),
    workspaceId,
    tabs: st.tabs,
    windows: st.windows,
    listedIn: (ws) => ws !== workspaceId && !!st.workspaces.find((w) => w.id === ws)?.items.projects.includes(key),
  });
  const ids: string[] = [];
  for (const tabId of plan.move) {
    useAnubis.getState().moveTabToWorkspace(tabId, workspaceId);
    ids.push(tabId);
  }
  for (const t of plan.create) {
    ids.push(useAnubis.getState().addTab(t.title, undefined, t.projectKey, { workspaceId, activate: false, ...(t.orchestrator ? { orchestrator: t.orchestrator } : {}) }));
  }
  if (ids[0] && useAnubis.getState().activeWorkspaceId === workspaceId) useAnubis.getState().setActiveTab(ids[0]);
}

/* ---- Following new orchestrators ---- */

/** Every orchestrator seen so far per project key (this page's run only: a restart starts from what it finds). */
let seenOrchestrators = new Map<string, string[]>();

/** Whether the project source has answered once: before that, its list is not the starting point. */
function sourceLoaded(): boolean {
  const mode = projectsMode(useAnubis.getState().settings);
  if (mode === 'builtin') return useProjects.getState().loaded;
  return useMetaView.getState().view !== null;
}

/**
 * A project's orchestrator list grew (its source reported one more, or a window named after one appeared): every
 * workspace listing the project gets the new orchestrator's tab (decisions.md "Workspaces follow new
 * orchestrators"). Never a tab twice; never a tab moved or closed. Exported for the tests.
 */
export function followOrchestrators(): void {
  if (!useAnubis.getState().loaded || !sourceLoaded()) return;
  const projects = allProjects().map((p) => ({ key: p.key, orchestrators: p.orchestrators.map((o) => o.sessionName) }));
  const { gained, seen } = orchestratorsGained(seenOrchestrators, projects);
  seenOrchestrators = seen;
  for (const g of gained) {
    for (const ws of useAnubis.getState().workspaces) {
      if (!ws.items.projects.includes(g.key)) continue;
      const st = useAnubis.getState();
      const plan = followTabsPlan({ key: g.key, added: g.names, workspaceId: ws.id, tabs: st.tabs, windows: st.windows });
      for (const c of plan.claim) st.setTabOrchestrator(c.tabId, c.orchestrator);
      for (const t of plan.create) st.addTab(t.title, undefined, t.projectKey, { workspaceId: ws.id, activate: false, orchestrator: t.orchestrator });
    }
  }
}

/** Watches the project sources and the windows; returns the stop function. */
export function startFollowingOrchestrators(): () => void {
  let last: unknown[] = [];
  const check = () => {
    const st = useAnubis.getState();
    const now = [st.windows, st.settings, st.loaded, useMetaView.getState().view, useProjects.getState().list, useProjects.getState().loaded];
    if (now.length === last.length && now.every((v, i) => v === last[i])) return;
    last = now;
    followOrchestrators();
  };
  const offs = [useAnubis.subscribe(check), useMetaView.subscribe(check), useProjects.subscribe(check)];
  check();
  return () => offs.forEach((off) => off());
}

/**
 * "Add to workspace…" (the Projects and Jira views): a second menu listing every workspace, ticked when it holds the
 * item; choosing one adds or removes it there. "New workspace" makes one holding it (and shows it).
 */
export function addToWorkspaceMenu(kind: 'projects' | 'jira', value: string, at: { x: number; y: number }): void {
  const st = useAnubis.getState();
  const report = (p: Promise<string | null>) =>
    void p.then((err) => {
      if (err) useUi.getState().ask({ title: 'Not changed', body: [err], actions: [] });
    });
  const items: MenuItem[] = [
    ...sortedWorkspaces(st.workspaces).map((w): MenuItem => {
      const has = w.items[kind].includes(value);
      return { label: w.title, checked: has, testId: 'add-to-workspace-item', onSelect: () => report(has ? removeItem(w.id, kind, value) : addItem(w.id, kind, value)) };
    }),
    'separator',
    {
      label: 'New workspace',
      testId: 'add-to-new-workspace',
      onSelect: () => {
        const id = useAnubis.getState().addWorkspace();
        report(addItem(id, kind, value));
      },
    },
  ];
  useUi.getState().openContextMenu({ label: `Add ${value} to workspace`, x: at.x, y: at.y, items });
}

/** The shown workspace's folders: its default folders (New session lists them first; a new shell opens in the first). */
export function shownWorkspaceDirs(): string[] {
  const st = useAnubis.getState();
  return st.workspaces.find((w) => w.id === st.activeWorkspaceId)?.items.dirs ?? [];
}
