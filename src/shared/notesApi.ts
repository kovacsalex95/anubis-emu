import type { NoteInfo, NoteResult } from './notes';

/** Each workspace's open note (a file name, or null when its tab is shown), as main keeps it. */
export type OpenNotes = Record<string, string | null>;
type WithOpen<T extends object> = NoteResult<T & { openNotes: OpenNotes }>;

/**
 * The page's `window.anubis.notes` (src/preload/notes.ts): a workspace's notes, by workspace id and file name. Main
 * checks every name and keeps `Workspace.openNote` in step; calls that may change it answer with every workspace's
 * open note (decisions.md "Notes").
 */
export type NotesApi = {
  list(workspaceId: string): Promise<{ notes: NoteInfo[]; openNotes: OpenNotes }>;
  read(workspaceId: string, name: string): Promise<NoteResult<{ text: string }>>;
  /** Refused over 5 MB, or when the note is gone. */
  write(workspaceId: string, name: string, text: string): Promise<NoteResult<object>>;
  /** A new `scratch-<n>.md`, shown in the workspace at once. */
  create(workspaceId: string): Promise<WithOpen<{ name: string }>>;
  /** `to` is what the person typed; `.md` is added. */
  rename(workspaceId: string, from: string, to: string): Promise<WithOpen<{ name: string }>>;
  move(fromWorkspaceId: string, name: string, toWorkspaceId: string): Promise<WithOpen<{ name: string }>>;
  copy(fromWorkspaceId: string, name: string, toWorkspaceId: string): Promise<WithOpen<{ name: string }>>;
  /** To the OS trash. */
  delete(workspaceId: string, name: string): Promise<WithOpen<object>>;
  /** Shows the note in place of the workspace's tab; null shows the tab again. */
  setOpen(workspaceId: string, name: string | null): Promise<WithOpen<object>>;
  /** A copy wherever the person picks; `path` null when the dialog was cancelled. */
  export(workspaceId: string, name: string): Promise<NoteResult<{ path: string | null }>>;
};
