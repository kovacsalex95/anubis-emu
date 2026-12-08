import type { PublicState, Win, LayoutSave, Settings, SettingsPatch, WindowCreate, WorkspaceItems } from './state';
import type { DirCheck } from './workspaceItems';
import type { LaunchSpec } from './launch';
import type { StatusMap } from './status';
import type { LaunchCard, MetaView, StartViaMetaResult } from './meta';
import type { SessionsApi } from './sessionsApi';
import type { ViewsApi } from './viewsApi';
import type { IntegrationsApi } from './integrationsApi';
import type { ProjectsApi } from './projectsApi';
import type { ProvidersApi } from './providersApi';
import type { NotesApi } from './notesApi';
import type { Platform } from './shortcuts';
import type { WindowChrome } from './windowChrome';
import type { CloudIdResult, JiraIssueResult, JiraSearchResult, JiraSettingsPatch, JiraSprint, JiraStatus, JiraTestResult, SetTokenResult } from './jira';

/** `outside`: refused only because no work folder holds the folder, which could become one. */
export type LaunchResult = { ok: true; sessionId: string } | { ok: false; error: string; outside?: string };
export type { SettingsPatch };

/** The one object the preload exposes as `window.anubis`. No "run command" function. */
export type PtyEvent = { t: 'd'; d: string } | { t: 'x'; code: number; signal: number | null };

export interface AnubisApi {
  pty: {
    open(winId: string, cols: number, rows: number): Promise<void>;
    input(winId: string, data: string): Promise<void>;
    resize(winId: string, cols: number, rows: number): Promise<void>;
    close(winId: string): Promise<void>;
    /** Output and exit of the window's shell. Returns an unsubscribe function. */
    onEvent(winId: string, cb: (ev: PtyEvent) => void): () => void;
  };
  state: {
    get(): Promise<PublicState>;
    save(layout: LayoutSave): Promise<void>;
    /** Main changed windows (launch, session id follow). */
    onWindows(cb: (windows: Win[]) => void): () => void;
  };
  /** Main creates and removes windows; the page owns their layout (`state.save`). */
  windows: {
    /** A new shell window (and its tab, if main does not have it yet). Resolves with main's copy. */
    create(req: WindowCreate): Promise<Win>;
    /** Removes the window and ends its shell. */
    close(winId: string): Promise<void>;
    /**
     * The folder the window's shell is in now (main checks it: it exists, under a work folder or home), else its
     * stored folder. Main also stores it as the window's folder.
     */
    liveCwd(winId: string): Promise<string>;
    /**
     * Each window's live folder (shown in its pane header, whatever it is) and accepted folder (where new shells open;
     * main stores it as the window's folder), read in one go. Windows main does not know are left out.
     */
    liveFolders(winIds: string[]): Promise<Record<string, LiveFolder>>;
    /** The git branch at the window's stored folder (a short hash when detached; null outside git): for automatic names. */
    branch(winId: string): Promise<string | null>;
  };
  /** A workspace's items (projects, folders, Jira issues): main checks and stores them; layout saves never change them. */
  workspaces: {
    /** Whether a folder can be a workspace's folder: it exists and is under a work folder. */
    checkDir(path: string): Promise<DirCheck>;
    /** Replaces the workspace's items; refused (with the reason) when a new folder fails `checkDir`. */
    setItems(workspaceId: string, items: WorkspaceItems): Promise<{ ok: true; items: WorkspaceItems } | { ok: false; error: string }>;
    /** The workspace's folders that are no longer folders (gone, or a file now): the Workspace view marks them. */
    missingDirs(workspaceId: string): Promise<string[]>;
  };
  /** Validates the spec and types the command line into the window's shell. Never takes a string command. */
  launch(winId: string, spec: LaunchSpec): Promise<LaunchResult>;
  /** Git repositories directly under each work folder, with their current branch (null: detached or unreadable). */
  repos: { list(): Promise<RepoGroup[]> };
  status: {
    get(): Promise<StatusMap>;
    onUpdate(cb: (m: StatusMap) => void): () => void;
    /** A notification was clicked: show that window. */
    onReveal(cb: (winId: string) => void): () => void;
  };
  dialog: {
    pickPromptFile(): Promise<string | null>;
    /** A folder, as a shell path; null when cancelled; an error when the shells cannot see it. */
    pickFolder(start?: string): Promise<PickedFolder>;
  };
  /** META (metaBridge): read-only. A card is launched by its file path; main re-reads the file. */
  meta: {
    snapshot(force: boolean): Promise<MetaView>;
    cards(): Promise<LaunchCard[]>;
    onCards(cb: (cards: LaunchCard[]) => void): () => void;
    launchCard(winId: string, file: string): Promise<LaunchResult>;
    dismissCard(file: string): Promise<void>;
    /** Types `/start <KEY>` (no Enter) into the idle META session; with a label, `/start <KEY> <label>`. */
    start(key: string, label?: string | null): Promise<StartViaMetaResult>;
  };
  /** Jira: read-only. The page never receives the token; it only learns `tokenConfigured`. */
  jira: {
    status(): Promise<JiraStatus>;
    setSettings(patch: JiraSettingsPatch): Promise<JiraStatus>;
    setToken(token: string): Promise<SetTokenResult>;
    clearToken(): Promise<void>;
    test(): Promise<JiraTestResult>;
    /** Reads the site's cloud id; stores nothing. */
    discoverCloudId(site: string): Promise<CloudIdResult>;
    mySprint(force: boolean): Promise<JiraSprint>;
    issue(key: string): Promise<JiraIssueResult>;
    /** A key, a link or free text (escaped into JQL by main): at most 20 issues, the user's own first. */
    search(text: string): Promise<JiraSearchResult>;
  };
  settings: {
    get(): Promise<Settings>;
    set(patch: SettingsPatch): Promise<Settings>;
    /** Problems with the given folders, by field (an empty object: all fine). Settings checks before saving. */
    checkFolders(f: { workspaceRoots?: string[]; metaRoot?: string }): Promise<FolderProblems>;
    /** Main changed the settings (from any call): the whole new object. */
    onChanged(cb: (s: Settings) => void): () => void;
  };
  clipboard: {
    read(): Promise<string>;
    write(text: string): Promise<void>;
  };
  openExternal(url: string): Promise<void>;
  /**
   * Read-only facts about the machine: `info` is read once at start by main; `platform` is a constant. `quit` is the
   * real quit (Quit application): main asks first when sessions are busy.
   */
  app: { info(): Promise<AppInfo>; platform: Platform; quit(): Promise<void> };
  /** The app window, for the title bar (decisions.md "The window's own title bar"). */
  appWindow: {
    /** The frame the window was made with, and whether it is maximized now. */
    chrome(): Promise<WindowChrome>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    /** Like the system's close button: hides to the tray, or minimizes. Never quits. */
    close(): Promise<void>;
    /** The window was maximized or restored (by the button, a double-click or the window manager). */
    onMaximized(cb: (maximized: boolean) => void): () => void;
  };
  /** The Sessions tree's calls (src/shared/sessionsApi.ts, src/preload/sessions.ts). */
  sessions: SessionsApi;
  /** The Projects and Jira views' calls (src/shared/viewsApi.ts, src/preload/views.ts). */
  views: ViewsApi;
  /** The app's Claude Code hook (src/shared/integrationsApi.ts). */
  integrations: IntegrationsApi;
  /** The built-in projects (src/shared/projectsApi.ts). */
  projects: ProjectsApi;
  /** The provider host (src/shared/providersApi.ts). */
  providers: ProvidersApi;
  /** A workspace's notes (src/shared/notesApi.ts). */
  notes: NotesApi;
}

export type RepoInfo = { path: string; branch: string | null };
/** The repositories one level under one work folder. */
export type RepoGroup = { root: string; repos: RepoInfo[] };
/** `error`: cannot be used; `warning`: can be saved, but something will not work. */
/** A shell's folder as its pane shows it (`live`) and as main keeps it (`accepted`): `main/liveCwd.ts`. */
export type LiveFolder = { live: string | null; accepted: string };

/** A folder from the OS dialog: null when cancelled, else its shell path or why the shells cannot open it. */
export type PickedFolder = { path: string } | { error: string } | null;

export type FolderProblem = { error?: string; warning?: string };
export type FolderProblems = { workspaceRoots?: FolderProblem; metaRoot?: FolderProblem };

/** `claudeVersion`: the first word of `claude --version` (e.g. `2.1.335`), or null when it could not be read. */
export type AppInfo = { claudeVersion: string | null };
