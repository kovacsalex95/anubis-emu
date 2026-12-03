import { create } from 'zustand';
import type { ReadyJob } from '../../../../shared/sessions';
import { anchorFor } from '../../../../shared/sessionsTree';
import { canResume } from '../../../../shared/resume';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';

/** The ready jobs main found (worker launch files and META's cards), pushed on every change. */
export const useReadyJobs = create<{ jobs: ReadyJob[]; set(jobs: ReadyJob[]): void }>((set) => ({
  jobs: [],
  set: (jobs) => set({ jobs }),
}));

/** Windows whose session or shell has ended: their children are lifted to the tab level. */
export function closedSet(st: { windows: { id: string }[]; statuses: Record<string, { status: string } | undefined>; exited: Record<string, boolean> }): Set<string> {
  return new Set(st.windows.filter((w) => st.statuses[w.id]?.status === 'exited' || st.exited[w.id]).map((w) => w.id));
}

let started = false;

/**
 * Starts once, at app level (this module is imported by the Sessions view, which the sidebar imports at start):
 * loads and follows the ready jobs, feeds the status bar's "jobs ready" and the Projects badge, and
 * drops a parent link once its closed parent can no longer be resumed.
 */
export function startReadyJobs(): void {
  if (started || typeof window === 'undefined' || !window.anubis?.sessions) return;
  started = true;
  const api = window.anubis.sessions;
  void api.jobs().then((j) => useReadyJobs.getState().set(j), (err: unknown) => console.error('ready jobs', err));
  api.onJobs((j) => useReadyJobs.getState().set(j));

  const feed = () => {
    const st = useAnubis.getState();
    const jobs = useReadyJobs.getState().jobs.filter((j) => !j.error);
    const closed = closedSet(st);
    const first = jobs[0];
    const anchor = first ? anchorFor(first, st.windows, st.tabs, closed) : null;
    const cur = useUi.getState().jobsReady;
    const firstWinId = anchor?.id ?? null;
    if (cur.count !== jobs.length || cur.firstWinId !== firstWinId) useUi.getState().setJobsReady(jobs.length, firstWinId);

    if (!st.loaded) return;
    for (const w of st.windows) {
      if (!w.parentWinId || !closed.has(w.parentWinId)) continue;
      const p = st.windows.find((x) => x.id === w.parentWinId);
      if (p && !canResume(p, st.statuses[p.id], !!st.exited[p.id])) st.setWinParent(w.id, null);
    }
  };
  useReadyJobs.subscribe(feed);
  useAnubis.subscribe(feed);
  feed();
}
