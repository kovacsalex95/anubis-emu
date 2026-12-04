import { isOrchestratorOf } from '../../shared/state';
import { orchestratorTarget } from '../../shared/workspaceItems';
import { useAnubis } from './store';

/**
 * The tab a window of orchestrator `sessionName` (of project `key`) opens in, when a workspace lists the project
 * (decisions.md "Workspaces follow new orchestrators"): its tab in the shown workspace, else in the first workspace
 * listing it, made there when missing. Null for any other name, or when no workspace lists the project.
 */
export function orchestratorTab(key: string, sessionName: string | null | undefined): string | null {
  if (!sessionName || !isOrchestratorOf(sessionName, key)) return null;
  const st = useAnubis.getState();
  const t = orchestratorTarget({ key, name: sessionName, activeWorkspaceId: st.activeWorkspaceId, workspaces: st.workspaces, tabs: st.tabs, windows: st.windows });
  if (!t) return null;
  if (t.kind === 'tab') return t.tabId;
  if (t.kind === 'claim') {
    st.setTabOrchestrator(t.tabId, t.orchestrator);
    return t.tabId;
  }
  return st.addTab(t.title, undefined, t.projectKey, { workspaceId: t.workspaceId, activate: false, orchestrator: t.orchestrator });
}

/**
 * The tab for a project key (by key, then by a tab titled with it), created when missing. META's own tab carries no
 * project key: META is not a project. A window of one of the project's orchestrators (`sessionName`) goes to that
 * orchestrator's tab first (`orchestratorTab`).
 */
export function tabForProjectKey(key: string, sessionName?: string | null): string {
  const orch = orchestratorTab(key, sessionName);
  if (orch) return orch;
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.projectKey === key) ?? st.tabs.find((t) => t.title === key);
  return tab ? tab.id : st.addTab(key, undefined, key === 'META' ? undefined : key);
}
