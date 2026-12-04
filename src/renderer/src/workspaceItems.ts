import type { WorkspaceItems } from '../../shared/state';
import { projectTabsPlan, withItem, type ItemKind } from '../../shared/workspaceItems';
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
  for (const t of plan.create) ids.push(useAnubis.getState().addTab(t.title, undefined, t.projectKey, { workspaceId, activate: false }));
  if (ids[0] && useAnubis.getState().activeWorkspaceId === workspaceId) useAnubis.getState().setActiveTab(ids[0]);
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
