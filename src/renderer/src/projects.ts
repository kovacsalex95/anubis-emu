import { create } from 'zustand';
import type { BuiltinProject, BuiltinStatus } from '../../shared/projects';
import { projectContext, startPrefill, type ProjectContext } from '../../shared/projects';
import { useAnubis } from './store';
import { useUi } from './ui';
import { canResume } from './resume';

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

/** The live context of a project from the page's state (windows, statuses). */
export function contextOf(key: string): ProjectContext {
  const st = useAnubis.getState();
  return projectContext(key, st.windows, (id) => st.statuses[id]?.status, (w) => canResume(w, st.statuses[w.id], !!st.exited[w.id]));
}

/** Start: the New session dialog, prefilled. */
export function startBuiltin(p: BuiltinProject): void {
  useUi.getState().openNewSession(startPrefill(p));
}
