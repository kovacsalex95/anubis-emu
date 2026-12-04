import { useMemo } from 'react';
import { create } from 'zustand';
import type { BuiltinProject, BuiltinStatus } from '../../shared/projects';
import { startPrefill } from '../../shared/projects';
import {
  BUILTIN_CAN,
  META_CAN,
  fromBuiltin,
  fromSnapshot,
  orchestratorNamesIn,
  projectContext,
  providerCan,
  rawSessionName,
  type Project,
  type ProjectAction,
  type ProjectContext,
  type SourceCan,
} from '../../shared/projectModel';
import type { MetaView } from '../../shared/meta';
import { useAnubis } from './store';
import { useUi } from './ui';
import { canResume, resumeWindow } from './resume';
import { useMetaView, startViaMeta } from './meta';
import { projectsMode, runProviderAction, useProjectsMode, type ProjectsMode } from './providers';
import { revealWindow } from './components/TabView';
import { typeMetaCommand } from './views/projects/metaCommand';
import { orchestratorTab } from './tabs';
import { moveToTab } from './views/sessions/treeActions';
import { parseRole } from '../../shared/sessions';

/**
 * Before an ended orchestrator is resumed from its project: when its window sits in a tab of a workspace that does not
 * list the project, it moves to its orchestrator's tab (`orchestratorTab`). One already in a workspace listing the
 * project, or one with workers under it, stays where it is.
 */
function intoOrchestratorTab(winId: string): void {
  const st = useAnubis.getState();
  const w = st.windows.find((x) => x.id === winId);
  const name = w?.claude?.name;
  const r = parseRole(name);
  if (!w || !name || r.role !== 'orch' || !r.key) return;
  const wsId = st.tabs.find((t) => t.id === w.tabId)?.workspaceId;
  if (st.workspaces.find((x) => x.id === wsId)?.items.projects.includes(r.key)) return;
  // Its workers keep their place under it: an orchestrator with workers is resumed where it is.
  if (st.windows.some((x) => x.parentWinId === winId)) return;
  const target = orchestratorTab(r.key, name);
  if (target && target !== w.tabId) moveToTab(winId, target);
}

/** The built-in projects, loaded at app level and kept in step with main's pushes. */
export const useProjects = create<{
  list: BuiltinProject[];
  loaded: boolean;
  error: string | null;
  load(): Promise<void>;
  setStatus(key: string, status: BuiltinStatus): Promise<string | null>;
  remove(key: string): Promise<string | null>;
}>((set) => ({
  list: [],
  loaded: false,
  error: null,
  async load() {
    try {
      set({ list: await window.anubis.projects.list(), loaded: true, error: null });
    } catch (err) {
      set({ loaded: true, error: String(err) });
    }
  },
  async setStatus(key, status) {
    const res = await window.anubis.projects.setStatus(key, status);
    if (!res.ok) return res.error;
    set({ list: res.projects });
    return null;
  },
  async remove(key) {
    const res = await window.anubis.projects.remove(key);
    if (!res.ok) return res.error;
    set({ list: res.projects });
    return null;
  },
}));

export function startProjectsSync(): () => void {
  void useProjects.getState().load();
  return window.anubis.projects.onChanged((list) => useProjects.setState({ list, loaded: true }));
}

/* ---- One project list, whatever the source ---- */

/** What the Projects view and the toolbar read: the projects, what their source can do, and its name for tooltips. */
export type ProjectList = { mode: ProjectsMode; projects: Project[]; can: SourceCan[]; by: string };

/** Every source as `Project`s: the active provider's snapshot, META's folder, or the built-in list. */
export function projectList(mode: ProjectsMode, view: MetaView | null, builtin: readonly BuiltinProject[], windows: Parameters<typeof orchestratorNamesIn>[1]): ProjectList {
  if (mode === 'builtin') return { mode, projects: builtin.map((p) => fromBuiltin(p, orchestratorNamesIn(p.key, windows))), can: [...BUILTIN_CAN], by: 'Anubis' };
  if (!view?.ok) return { mode, projects: [], can: [], by: 'META' };
  const source = view.provider ? 'provider' : 'meta';
  return {
    mode,
    projects: view.projects.map((p) => fromSnapshot(p, source, orchestratorNamesIn(p.key, windows))),
    can: view.provider ? providerCan(view.provider.capabilities) : [...META_CAN],
    by: view.provider?.name ?? 'META',
  };
}

export function useProjectList(): ProjectList {
  const mode = useProjectsMode();
  const view = useMetaView((s) => s.view);
  const builtin = useProjects((s) => s.list);
  const windows = useAnubis((s) => s.windows);
  return useMemo(() => projectList(mode, view, builtin, windows), [mode, view, builtin, windows]);
}

/** The live context of a project from the page's state (windows, statuses). */
export function contextOf(p: Pick<Project, 'key' | 'orchestrators'>): ProjectContext {
  const st = useAnubis.getState();
  return projectContext(p, st.windows, (id) => st.statuses[id]?.status, (w) => canResume(w, st.statuses[w.id], !!st.exited[w.id]));
}

function builtinOf(key: string): BuiltinProject | undefined {
  return useProjects.getState().list.find((x) => x.key === key);
}

/** Start: the New session dialog, prefilled (a label names a further orchestrator). */
export function startBuiltin(p: BuiltinProject, label: string | null = null): void {
  useUi.getState().openNewSession(startPrefill(p, label));
}

/**
 * Start (or Continue without a window) as the source does it: built-in → the New session dialog; META's folder →
 * `/start <KEY> [label]` typed into META; a provider → its `start` action (with `args.label`). Returns a note or null.
 */
export async function startProject(key: string, label: string | null = null, viewAction: 'start' | 'continue' = 'start'): Promise<string | null> {
  const mode = projectsMode(useAnubis.getState().settings);
  if (mode === 'builtin') {
    const p = builtinOf(key);
    if (!p) return `${key} is not in the list`;
    startBuiltin(p, label);
    return null;
  }
  if (label === null) return typeMetaCommand('start', key, viewAction);
  if (mode === 'meta') return startViaMeta(key, label);
  return runProviderAction({ action: 'start', key, args: { label } });
}

/** Runs one action of a row; returns a note for under it, or null. */
export async function runProjectAction(p: Project, a: ProjectAction): Promise<string | null> {
  switch (a.id) {
    case 'focus':
      if (a.winId) revealWindow(a.winId);
      return null;
    case 'continue':
    case 'start':
      if (a.winId) {
        if (a.resume) intoOrchestratorTab(a.winId);
        revealWindow(a.winId);
        if (!a.resume) return null;
        const res = await resumeWindow(a.winId);
        return res.ok ? null : res.error;
      }
      return startProject(p.key, null, a.id);
    case 'edit': {
      const b = builtinOf(p.key);
      if (b) {
        useUi.getState().openProject({
          originalKey: b.key,
          draft: { key: b.key, title: b.title, repos: b.repos, ...(b.jiraKey ? { jiraKey: b.jiraKey } : {}), ...(b.docsDir ? { docsDir: b.docsDir } : {}) },
        });
      }
      return null;
    }
    case 'delete':
      useUi.getState().ask({
        title: `Delete ${p.key}?`,
        body: [`"${p.title}" leaves the project list. Its repositories, sessions and files are not touched.`],
        actions: [{ label: 'Delete', danger: true, run: () => void useProjects.getState().remove(p.key) }],
      });
      return null;
    default:
      if (p.source === 'builtin') return useProjects.getState().setStatus(p.key, a.id);
      if (a.id === 'active') return null;
      return typeMetaCommand(a.id, p.key, a.id);
  }
}

/**
 * "New session…": a raw session for the project, whatever its source (no orchestrator, no provider round trip): New
 * session, prefilled with its first repository and `<KEY> · main` (decisions.md "Several orchestrators").
 */
export function startRawSession(p: Pick<Project, 'key' | 'repos'>): void {
  const names = useAnubis.getState().windows.flatMap((w) => (w.claude ? [w.claude.name] : []));
  useUi.getState().openNewSession({ cwd: p.repos[0] ?? null, name: rawSessionName(p.key, names), key: p.key });
}

/** One orchestrator from the main button's menu: show it, resume it, or start it. */
export async function openOrchestrator(p: Project, label: string | null, act: 'focus' | 'resume' | 'start', winId: string | null): Promise<string | null> {
  if (act === 'start' || !winId) return startProject(p.key, label);
  if (act === 'resume') intoOrchestratorTab(winId);
  revealWindow(winId);
  if (act === 'focus') return null;
  const res = await resumeWindow(winId);
  return res.ok ? null : res.error;
}
