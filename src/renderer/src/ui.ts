import { create } from 'zustand';
import type { MenuItem } from './components/ui/Menu';
import type { ProjectInput } from '../../shared/projects';

export type ColorTarget = { kind: 'win' | 'tab' | 'workspace'; id: string; x: number; y: number };
/**
 * A new shell's pane while its folder picker shows (decisions.md "New shells start with a folder picker"). It is not
 * a window: main never sees it, and nothing runs until a folder is picked. Its id becomes the window's id.
 */
export type PendingPane = {
  tabId: string;
  /** The window it was made from: its live folder is the preselected choice. */
  sourceWinId?: string;
  /** "Split as worker": the new window's parent in the tree. */
  parentWinId?: string;
  /** New tab made this tab for it: cancelling closes the tab while it is still empty. */
  madeTab?: boolean;
};

/** Where a popover opened from an element goes: under it, `inset` px in from its left edge. */
export function anchorUnder(el: Element | null | undefined, inset = 20): { x: number; y: number } {
  const r = el?.getBoundingClientRect();
  return { x: (r?.left ?? 60) + inset, y: (r?.bottom ?? 60) + 4 };
}

/** The name-and-colour editor of a tab or a window (double-click), anchored at x, y. */
export type EditTarget = { kind: 'win' | 'tab'; id: string; x: number; y: number };
export type ConfirmAction = { label: string; danger?: boolean; run: () => void };
export type ConfirmRequest = { title: string; body: string[]; actions: ConfirmAction[] };

export type DialogKind = 'new-session' | 'settings' | 'palette' | 'project' | 'import' | 'provider-import' | 'workspace-items';

/** The workspace items picker: which workspace, and the section it opens on. */
export type ItemsTarget = { workspaceId: string; section: 'projects' | 'dirs' | 'jira' };

/** Start's prefill for the New session dialog (repo, name, the project's tab). */
/** `winId`: opened from a shell's Claude Session button; "This shell" is then the target, and the default. */
export type NewSessionPrefill = { cwd: string | null; name: string; key: string; winId?: string };
/** The project form: `originalKey` null adds, else edits; `draft` prefills (a Jira row, an edit). */
export type ProjectDraft = { originalKey: string | null; draft: Partial<ProjectInput> };

/** A right-click menu: where, and what it offers. */
export type ContextMenu = { label: string; x: number; y: number; items: MenuItem[] };

export type SettingsSection = 'general' | 'terminal' | 'integrations' | 'jira';

type Ui = {
  dialog: DialogKind | null;
  openDialog(d: DialogKind | null): void;
  newSessionPrefill: NewSessionPrefill | null;
  /** Opens the New session dialog prefilled (Start on a built-in project). */
  openNewSession(prefill: NewSessionPrefill | null): void;
  projectDraft: ProjectDraft | null;
  openProject(d: ProjectDraft): void;
  itemsTarget: ItemsTarget | null;
  /** The picker for a workspace's projects, folders and Jira issues. */
  openItems(t: ItemsTarget): void;
  /** The section Settings opens on. */
  settingsSection: SettingsSection;
  openSettings(section?: SettingsSection): void;
  colorTarget: ColorTarget | null;
  confirm: ConfirmRequest | null;
  openColor(t: ColorTarget | null): void;
  editTarget: EditTarget | null;
  openEdit(t: EditTarget | null): void;
  /** The shell whose Claude Code button opened that dialog. */
  claudeCodeWinId: string | null;
  openClaudeCode(winId: string | null): void;
  /** New shells' panes waiting for a folder (pane id → pane). */
  pendingPanes: Record<string, PendingPane>;
  setPendingPane(id: string, pane: PendingPane | null): void;
  ask(req: ConfirmRequest | null): void;
  /**
   * Ready jobs (filled by views/sessions/jobs.ts): the status bar's "jobs ready" count and the Projects badge. `firstWinId` is the
   * window the status bar focuses on click (the orchestrator of the first ready job), or null.
   */
  jobsReady: { count: number; firstWinId: string | null };
  setJobsReady(count: number, firstWinId?: string | null): void;
  /** Bumped when Jira's settings or token change: the Jira panel reloads at once. */
  jiraRev: number;
  bumpJira(): void;
  contextMenu: ContextMenu | null;
  openContextMenu(m: ContextMenu | null): void;
  /** The startup "sessions can be resumed" banner was dismissed (or used). */
  resumeBannerDone: boolean;
  dismissResumeBanner(): void;
};

export const useUi = create<Ui>((set) => ({
  dialog: null,
  openDialog: (dialog) => set(dialog === null ? { dialog, newSessionPrefill: null, projectDraft: null } : { dialog }),
  newSessionPrefill: null,
  openNewSession: (newSessionPrefill) => set({ dialog: 'new-session', newSessionPrefill }),
  projectDraft: null,
  openProject: (projectDraft) => set({ dialog: 'project', projectDraft }),
  itemsTarget: null,
  openItems: (itemsTarget) => set({ dialog: 'workspace-items', itemsTarget }),
  settingsSection: 'general',
  openSettings: (section = 'general') => set({ dialog: 'settings', settingsSection: section }),
  colorTarget: null,
  confirm: null,
  openColor: (colorTarget) => set({ colorTarget }),
  editTarget: null,
  openEdit: (editTarget) => set({ editTarget }),
  claudeCodeWinId: null,
  openClaudeCode: (claudeCodeWinId) => set({ claudeCodeWinId }),
  pendingPanes: {},
  setPendingPane: (id, pane) =>
    set((s) => {
      const pendingPanes = { ...s.pendingPanes };
      if (pane) pendingPanes[id] = pane;
      else delete pendingPanes[id];
      return { pendingPanes };
    }),
  ask: (confirm) => set({ confirm }),
  jobsReady: { count: 0, firstWinId: null },
  setJobsReady: (count, firstWinId = null) => set({ jobsReady: { count: Math.max(0, count | 0), firstWinId } }),
  jiraRev: 0,
  bumpJira: () => set((s) => ({ jiraRev: s.jiraRev + 1 })),
  contextMenu: null,
  openContextMenu: (contextMenu) => set({ contextMenu }),
  resumeBannerDone: false,
  dismissResumeBanner: () => set({ resumeBannerDone: true }),
}));
