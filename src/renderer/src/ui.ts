import { create } from 'zustand';

export type ColorTarget = { kind: 'win' | 'tab'; id: string; x: number; y: number };
export type ConfirmAction = { label: string; danger?: boolean; run: () => void };
export type ConfirmRequest = { title: string; body: string[]; actions: ConfirmAction[] };

export type DialogKind = 'new-session' | 'settings';

type Ui = {
  dialog: DialogKind | null;
  openDialog(d: DialogKind | null): void;
  colorTarget: ColorTarget | null;
  confirm: ConfirmRequest | null;
  openColor(t: ColorTarget | null): void;
  ask(req: ConfirmRequest | null): void;
  /**
   * Ready jobs (the Sessions tree fills this): the status bar's "jobs ready" count and the Projects badge. `firstWinId` is the
   * window the status bar focuses on click (the orchestrator of the first ready job), or null.
   */
  jobsReady: { count: number; firstWinId: string | null };
  setJobsReady(count: number, firstWinId?: string | null): void;
  /** Bumped when Jira's settings or token change: the Jira panel reloads at once. */
  jiraRev: number;
  bumpJira(): void;
};

export const useUi = create<Ui>((set) => ({
  dialog: null,
  openDialog: (dialog) => set({ dialog }),
  colorTarget: null,
  confirm: null,
  openColor: (colorTarget) => set({ colorTarget }),
  ask: (confirm) => set({ confirm }),
  jobsReady: { count: 0, firstWinId: null },
  setJobsReady: (count, firstWinId = null) => set({ jobsReady: { count: Math.max(0, count | 0), firstWinId } }),
  jiraRev: 0,
  bumpJira: () => set((s) => ({ jiraRev: s.jiraRev + 1 })),
}));
