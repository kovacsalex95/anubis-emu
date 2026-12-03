import { create } from 'zustand';
import type { JiraSprint } from '../../shared/jira';
import { useUi } from './ui';

const REFRESH_MS = 5 * 60_000;

/**
 * The user's sprint, loaded at app level so the status bar's "Jira hh:mm" and the Jira view share one copy.
 * `syncedAt` is the last successful fetch (main's `fetchedAt`).
 */
export const useJira = create<{ sprint: JiraSprint | null; loading: boolean; syncedAt: number | null; load(force: boolean): Promise<void> }>(
  (set) => ({
    sprint: null,
    loading: false,
    syncedAt: null,
    async load(force) {
      set({ loading: true });
      try {
        const sprint = await window.anubis.jira.mySprint(force);
        set((s) => ({ sprint, syncedAt: sprint.ok ? sprint.fetchedAt : s.syncedAt }));
      } catch (err) {
        console.error('jira sprint failed', err);
      } finally {
        set({ loading: false });
      }
    },
  }),
);

/** Loads now, every 5 minutes, and at once (forced) when Jira's settings or token change. Returns the stop function. */
export function startJiraPolling(): () => void {
  const load = useJira.getState().load;
  void load(false);
  const t = setInterval(() => void load(false), REFRESH_MS);
  const off = useUi.subscribe((s, prev) => {
    if (s.jiraRev !== prev.jiraRev) void load(true);
  });
  return () => {
    clearInterval(t);
    off();
  };
}
