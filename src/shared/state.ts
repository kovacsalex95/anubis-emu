import { z } from 'zod';
import { IdSchema } from './ids';
import { LaunchSpecSchema, PermissionModeSchema, UUID_RE, NAME_RE } from './launch';
import { posixAbsPath } from './paths';
import { MAX_PROVIDERS, ProviderEntrySchema } from './provider';
import { KEY_RE } from './meta';
import { ISSUE_KEY_RE } from './jira';
import { parseRole } from './sessions';
import { WindowSizeSchema } from './windowSize';
import { NoteFileSchema } from './notes';

/** Eight colours readable on the dark theme. */
export const COLORS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'] as const;
export const ColorSchema = z.enum(COLORS);
export type Color = z.infer<typeof ColorSchema>;

export const TitleSchema = z.string().min(1).max(60);

/**
 * `titleAuto`: the app keeps the title up to date (decisions.md "Automatic names"). A rename turns it off; the
 * "Automatic name" checkbox turns it back on. Absent counts as off.
 */
export const TitleAutoSchema = z.boolean().optional();

/**
 * Tabs and windows from a state.json older than `titleAuto`: a title the app made (`Tab 3`, `shell 2`, the first
 * start's `Main`) counts as automatic, any other as the user's. Items that already carry the flag, and anything that is not an object, are
 * left as they are.
 */
export function migrateTitleAuto(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((it: unknown) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return it;
    const o = it as Record<string, unknown>;
    if (typeof o.titleAuto === 'boolean') return o;
    return { ...o, titleAuto: typeof o.title === 'string' && /^(?:(?:Tab|shell) \d+|Main)$/.test(o.title) };
  });
}

/**
 * Tabs from a state.json older than `orchestrator`: a project tab a workspace made for an orchestrator was named after
 * it, so a tab whose title is an orchestrator of its own project key is that orchestrator's tab. Others are left as
 * they are.
 */
export function migrateTabOrchestrator(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((it: unknown) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return it;
    const o = it as Record<string, unknown>;
    if (o.orchestrator !== undefined || typeof o.projectKey !== 'string' || typeof o.title !== 'string') return o;
    return isOrchestratorOf(o.title, o.projectKey) ? { ...o, orchestrator: o.title } : o;
  });
}

/** Whether `name` is an orchestrator's session name (`<KEY> · orch[ <label>]`) of project `key`. */
export function isOrchestratorOf(name: string, key: string): boolean {
  const r = parseRole(name);
  return r.role === 'orch' && r.key === key && NAME_RE.test(name);
}

/** dockview's own JSON: opaque to main, bounded in size by the save handler. */
export const LayoutSchema = z.unknown();

/** A manual position in the Sessions tree: page-writable, layout-like. */
export const OrderSchema = z.number().int().min(0).max(1_000_000);

export const TabSchema = z
  .object({
    id: IdSchema,
    title: TitleSchema,
    titleAuto: TitleAutoSchema,
    color: ColorSchema,
    projectKey: z.string().max(40).optional(),
    /**
     * The orchestrator (`<KEY> · orch[ <label>]`, of `projectKey`) a workspace made this tab for (decisions.md
     * "Workspaces follow new orchestrators"). Main drops one that is not an orchestrator of the tab's key.
     */
    orchestrator: z.string().regex(NAME_RE).optional(),
    layout: LayoutSchema.optional(),
    /** Manual order in the Sessions tree; unset = creation order. */
    order: OrderSchema.optional(),
    /** Collapsed in the Sessions tree. */
    collapsed: z.boolean().optional(),
    /**
     * The workspace the tab belongs to. Optional on the way in (an older file, an older save); main always fills it
     * in (`normalizeWorkspaces`), so every stored tab has one.
     */
    workspaceId: IdSchema.optional(),
  })
  .strip();
export type Tab = z.infer<typeof TabSchema>;

export const MAX_WORKSPACES = 20;

/**
 * What a workspace holds besides its tabs: references only (project keys, shell paths, Jira issue keys). Main
 * changes them only through `workspaces:setItems` (decisions.md "Workspace items"); a stored list is still checked
 * here, so it is never trusted blindly.
 */
export const WorkspaceItemsSchema = z
  .object({
    projects: z.array(z.string().regex(KEY_RE)).max(100).catch([]).default([]),
    dirs: z.array(posixAbsPath(4096)).max(50).catch([]).default([]),
    jira: z.array(z.string().regex(ISSUE_KEY_RE)).max(100).catch([]).default([]),
  })
  .strip();
export type WorkspaceItems = z.infer<typeof WorkspaceItemsSchema>;
export const emptyItems = (): WorkspaceItems => ({ projects: [], dirs: [], jira: [] });

/**
 * A workspace: a named group of tabs, and of projects, folders and Jira issues (`items`), shown as a tab at the top.
 * The registry of workspaces lives here, beside the tabs, not inside projects: one workspace may hold several.
 */
export const WorkspaceSchema = z
  .object({
    id: IdSchema,
    title: TitleSchema,
    /** The title follows the automatic rule (its items' name, else `Workspace N`) until the user renames it. */
    titleAuto: z.boolean().catch(false).default(false),
    color: ColorSchema,
    /** Manual position in the top bar; unset = list order. */
    order: OrderSchema.optional(),
    /** The tab shown when this workspace is shown; main keeps it inside the workspace. */
    activeTabId: IdSchema.nullable().catch(null).default(null),
    items: WorkspaceItemsSchema.catch(emptyItems).default(emptyItems),
    /**
     * The note shown in place of the workspace's tab (a file name in its notes folder), or null: the tab is shown.
     * Main's: changed only through `notes:setOpen` and the note calls, never by a layout save (decisions.md "Notes").
     */
    openNote: NoteFileSchema.nullable().catch(null).default(null),
  })
  .strip();
export type Workspace = z.infer<typeof WorkspaceSchema>;

/**
 * Workspaces from a state.json older than notes: each gets `openNote: null` (the tab is shown, as before), and a
 * value that is not a note's file name becomes null too. Anything that is not an object is left as it is.
 */
export function migrateOpenNote(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((it: unknown) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return it;
    const o = it as Record<string, unknown>;
    if (o.openNote === null || (o.openNote !== undefined && NoteFileSchema.safeParse(o.openNote).success)) return o;
    return { ...o, openNote: null };
  });
}

/** The workspace an older state.json (one with no workspaces) is moved into. */
export const MIGRATED_WORKSPACE: Pick<Workspace, 'id' | 'title' | 'color'> = { id: 'ws-main', title: 'Main', color: 'blue' };

export const ClaudeInfoSchema = z
  .object({
    sessionId: z.string().regex(UUID_RE),
    name: z.string().regex(NAME_RE),
    lastLaunch: LaunchSpecSchema,
    startedAt: z.string().max(40),
    /** A claude process was seen for this session (so Resume makes sense). */
    seen: z.boolean().optional(),
    /**
     * A turn ran in this session (agents said `busy`, or the app's hook wrote a `Stop` for it). Claude Code keeps
     * no conversation for a session that never had a turn, so Resume needs this (decisions.md "Resume needs a turn").
     */
    talked: z.boolean().optional(),
  })
  .strip();
export type ClaudeInfo = z.infer<typeof ClaudeInfoSchema>;

export const WinSchema = z
  .object({
    id: IdSchema,
    tabId: IdSchema,
    title: TitleSchema,
    titleAuto: TitleAutoSchema,
    color: ColorSchema.optional(),
    kind: z.enum(['claude', 'shell']),
    cwd: posixAbsPath(4096),
    projectKey: z.string().max(40).optional(),
    claude: ClaudeInfoSchema.optional(),
    /**
     * The orchestrator this window works for. Page-writable; main keeps it only when the parent
     * exists, in the same tab, with no cycle (`validParents` in stateMerge.ts).
     */
    parentWinId: IdSchema.optional(),
    order: OrderSchema.optional(),
  })
  .strip();
export type Win = z.infer<typeof WinSchema>;

export const JiraSettingsSchema = z
  .object({
    site: z.string().max(200).default(''),
    email: z.string().max(200).default(''),
    /** A fresh profile uses the gateway with a scoped token; a stored 'site' (classic token) stays. */
    baseUrlMode: z.enum(['site', 'gateway']).default('gateway'),
    cloudId: z.string().max(100).default(''),
    /** Issue keys the user hid in the Jira view; pruned there when a key leaves the sprint. */
    hidden: z.array(z.string().max(40)).max(500).catch([]).default([]),
  })
  .strip();

export const VIEWS = ['sessions', 'projects', 'jira', 'workspace', 'notes'] as const;
export type View = (typeof VIEWS)[number];
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 280;

/**
 * The app shell's own state. Every field falls back to its default on a bad value (`.catch`), so a hand-edited
 * or older state.json never fails the whole file over a UI preference.
 */
export const UiSettingsSchema = z
  .object({
    view: z.enum(VIEWS).catch('sessions').default('sessions'),
    sidebarWidth: z.number().int().min(SIDEBAR_MIN).max(SIDEBAR_MAX).catch(SIDEBAR_DEFAULT).default(SIDEBAR_DEFAULT),
    sidebarOpen: z.boolean().catch(true).default(true),
    /** Collapsed groups in the views, by an id each view chooses (e.g. `projects:parked`). */
    collapsedGroups: z.array(z.string().max(200)).max(200).catch([]).default([]),
    /**
     * Use the system's window frame instead of the app's own title bar (decisions.md "The window's own title bar").
     * Read once when the window is created, so it takes effect after a restart. An older file has none: off.
     */
    systemFrame: z.boolean().catch(false).default(false),
  })
  .strip();
export type UiSettings = z.infer<typeof UiSettingsSchema>;

/** What the page may send for `settings.ui` (a whole object; strict, so a bad value is refused, not reset). */
export const UiSettingsPatchSchema = z
  .object({
    view: z.enum(VIEWS),
    sidebarWidth: z.number().int().min(SIDEBAR_MIN).max(SIDEBAR_MAX),
    sidebarOpen: z.boolean(),
    collapsedGroups: z.array(z.string().max(200)).max(200),
    systemFrame: z.boolean(),
  })
  .strict();

/** The Projects view's filters. */
export const ProjectsSettingsSchema = z
  .object({
    showDone: z.boolean().catch(false).default(false),
    showArchived: z.boolean().catch(false).default(false),
  })
  .strip();
export type ProjectsSettings = z.infer<typeof ProjectsSettingsSchema>;
export const ProjectsSettingsPatchSchema = z.object({ showDone: z.boolean(), showArchived: z.boolean() }).strict();

/** Terminal preferences. Each field falls back to its default on a bad value. */
export const FONT_SIZE_MIN = 9;
export const FONT_SIZE_MAX = 28;
export const FONT_SIZE_DEFAULT = 13;
export const TerminalSettingsSchema = z
  .object({
    fontSize: z.number().int().min(FONT_SIZE_MIN).max(FONT_SIZE_MAX).catch(FONT_SIZE_DEFAULT).default(FONT_SIZE_DEFAULT),
    /** A font family name; the bundled JetBrains Mono and the system monospace are the fallbacks. */
    fontFamily: z.string().max(100).regex(/^[\p{L}\p{N} _.-]*$/u).catch('JetBrains Mono').default('JetBrains Mono'),
    scrollback: z.number().int().min(1000).max(100_000).catch(10_000).default(10_000),
    copyOnSelect: z.boolean().catch(false).default(false),
  })
  .strip();
export type TerminalSettings = z.infer<typeof TerminalSettingsSchema>;

/** The font size after a zoom step (`0`: back to the default). */
export function zoomedSize(current: number, step: -1 | 0 | 1): number {
  if (step === 0) return FONT_SIZE_DEFAULT;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, current + step));
}
export const TerminalSettingsPatchSchema = z
  .object({
    fontSize: z.number().int().min(FONT_SIZE_MIN).max(FONT_SIZE_MAX),
    fontFamily: z.string().max(100).regex(/^[\p{L}\p{N} _.-]*$/u),
    scrollback: z.number().int().min(1000).max(100_000),
    copyOnSelect: z.boolean(),
  })
  .strict();

/**
 * Desktop notifications while the app is not focused: a window needs the user; a session finished a turn (busy →
 * idle). An older state.json (and a patch) may hold one boolean for both.
 */
export const NotificationsSchema = z
  .object({ needsYou: z.boolean().catch(true).default(true), finished: z.boolean().catch(false).default(false) })
  .strip();
export type Notifications = z.infer<typeof NotificationsSchema>;
const fromBoolean = (v: unknown) => (typeof v === 'boolean' ? { needsYou: v, finished: v } : v);
export const NotificationsPatchSchema = z.preprocess(fromBoolean, z.object({ needsYou: z.boolean(), finished: z.boolean() }).strict());

/** Windows: the WSL distro the shells run in; empty = WSL's default. Takes effect at the next start. */
export const WslDistroSchema = z.string().regex(/^(?:[A-Za-z0-9._-]{1,64})?$/);

export const MAX_ROOTS = 10;
/** The work folders: repos and launches must be under one of them. Empty = not set yet (first run). */
export const WorkspaceRootsSchema = z.array(posixAbsPath()).max(MAX_ROOTS);
/** META's folder, or '' when there is none (no META folder by default). */
export const MetaRootSchema = z.union([z.literal(''), posixAbsPath()]);

/**
 * Settings from an older state.json: a single `devRoot` becomes `workspaceRoots: [devRoot]`. Bad entries are dropped
 * (not the whole file), trailing slashes and duplicates removed, order kept.
 */
export function migrateSettings(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const o = { ...(raw as Record<string, unknown>) };
  let roots: unknown = o.workspaceRoots;
  if (roots === undefined && typeof o.devRoot === 'string') roots = [o.devRoot];
  delete o.devRoot;
  if (Array.isArray(roots)) {
    const seen = new Set<string>();
    o.workspaceRoots = roots
      .filter((r): r is string => posixAbsPath().safeParse(r).success)
      .map((r) => (r.length > 1 ? r.replace(/\/+$/, '') : r))
      .filter((r) => (seen.has(r) ? false : (seen.add(r), true)))
      .slice(0, MAX_ROOTS);
  } else {
    delete o.workspaceRoots;
  }
  if (o.metaRoot !== undefined && !MetaRootSchema.safeParse(o.metaRoot).success) delete o.metaRoot;
  return o;
}

/** Settings the page may change with `settings:set`. Jira settings go through their own handler. */
export const SettingsPatchSchema = z
  .object({
    workspaceRoots: WorkspaceRootsSchema.min(1),
    metaRoot: MetaRootSchema,
    autoEnter: z.boolean(),
    defaultPermissionMode: PermissionModeSchema,
    notifications: NotificationsPatchSchema,
    ui: UiSettingsPatchSchema,
    projects: ProjectsSettingsPatchSchema,
    terminal: TerminalSettingsPatchSchema,
    wslDistro: WslDistroSchema,
  })
  .partial()
  .strict();
/** What the page sends (the input side: `notifications` may still be a boolean). */
export type SettingsPatch = z.input<typeof SettingsPatchSchema>;

/** A fresh state has no folder set: the first run asks for the work folders, and META stays off until it is set. */
export const SettingsObjectSchema = z
    .object({
      workspaceRoots: WorkspaceRootsSchema.default([]),
      metaRoot: MetaRootSchema.default(''),
      /** On for a fresh profile; a stored value is kept. */
      autoEnter: z.boolean().default(true),
      defaultPermissionMode: PermissionModeSchema.default('auto'),
      notifications: z.preprocess((v) => fromBoolean(v ?? {}), NotificationsSchema).catch(() => NotificationsSchema.parse({})),
      jira: JiraSettingsSchema.default(() => JiraSettingsSchema.parse({})),
      ui: UiSettingsSchema.catch(() => UiSettingsSchema.parse({})).default(() => UiSettingsSchema.parse({})),
      projects: ProjectsSettingsSchema.catch(() => ProjectsSettingsSchema.parse({})).default(() => ProjectsSettingsSchema.parse({})),
      terminal: TerminalSettingsSchema.catch(() => TerminalSettingsSchema.parse({})).default(() => TerminalSettingsSchema.parse({})),
      wslDistro: WslDistroSchema.catch('').default(''),
      /** Trusted providers (main writes these through `providers:*`; `settings:set` cannot). */
      providers: z.array(ProviderEntrySchema).max(MAX_PROVIDERS).catch([]).default([]),
      /** The one active provider's id, or '' for none (the built-in list). */
      activeProvider: z.string().max(40).catch('').default(''),
    })
    .strip();
export const SettingsSchema = z.preprocess(migrateSettings, SettingsObjectSchema);
export type Settings = z.infer<typeof SettingsObjectSchema>;

/**
 * What the page may send back: layout, names, colours, workspaces. `claude` and `kind` are main's (merged in main).
 * `workspaces` may be left out (main keeps its own); when sent, it holds at least one.
 */
export const LayoutSaveSchema = z
  .object({
    tabs: z.array(TabSchema).max(50),
    windows: z
      .array(WinSchema.omit({ claude: true, kind: true }).extend({ kind: z.enum(['claude', 'shell']).optional() }))
      .max(200),
    activeTabId: IdSchema.nullable(),
    workspaces: z.array(WorkspaceSchema).min(1).max(MAX_WORKSPACES).optional(),
    activeWorkspaceId: IdSchema.optional(),
  })
  .strip();
export type LayoutSave = z.infer<typeof LayoutSaveSchema>;

/** state.json on disk. `secrets` never leaves main. */
export const PersistedStateObjectSchema = z
    .object({
      version: z.literal(1),
      tabs: z.preprocess((v) => migrateTabOrchestrator(migrateTitleAuto(v)), z.array(TabSchema)).default([]),
      windows: z.preprocess(migrateTitleAuto, z.array(WinSchema)).default([]),
      /** The shown tab: always the active workspace's `activeTabId` (kept in step by `normalizeWorkspaces`). */
      activeTabId: IdSchema.nullable().default(null),
      /** Absent in an older file: `normalizeWorkspaces` then puts every tab into one workspace, "Main". */
      workspaces: z.preprocess(migrateOpenNote, z.array(WorkspaceSchema).max(MAX_WORKSPACES)).default([]),
      activeWorkspaceId: IdSchema.nullable().default(null),
      settings: SettingsSchema.default(() => SettingsObjectSchema.parse({})),
      handledLaunchFiles: z.array(z.string().max(1024)).max(5000).default([]),
      /**
       * The app window's last normal size (main only: not in `PublicState`, and no page call can set it). Absent in an
       * older file, and a bad value is dropped, so the window opens at the default size (decisions.md "The window's size
       * is remembered, not its place").
       */
      windowSize: WindowSizeSchema.optional().catch(undefined),
      secrets: z
        .object({ jiraToken: z.string().max(10_000).optional() })
        .strip()
        .default({}),
    })
    .strip();
export type PersistedState = z.infer<typeof PersistedStateObjectSchema>;

/**
 * The workspace rules, applied to every state main parses (load and every update), so they hold whatever the page
 * sent. Pure and idempotent. An older state (no workspaces) becomes one workspace, "Main", holding every tab, with
 * today's selected tab as its own; nothing else changes.
 * - duplicate workspace ids are dropped (first wins), and there is always at least one workspace;
 * - `activeWorkspaceId` names one of them (else the first);
 * - every tab belongs to a workspace that exists (else the active one);
 * - each workspace's `activeTabId` is one of its own tabs (else its first, or null when it has none);
 * - the top-level `activeTabId` is the active workspace's.
 */
export function normalizeWorkspaces(s: PersistedState): PersistedState {
  const seen = new Set<string>();
  let workspaces = s.workspaces.filter((w) => (seen.has(w.id) ? false : (seen.add(w.id), true)));
  if (workspaces.length === 0) {
    workspaces = [{ ...MIGRATED_WORKSPACE, titleAuto: false, activeTabId: s.activeTabId, items: emptyItems(), openNote: null }];
  }
  const ids = new Set(workspaces.map((w) => w.id));
  const activeWorkspaceId = s.activeWorkspaceId && ids.has(s.activeWorkspaceId) ? s.activeWorkspaceId : workspaces[0]!.id;
  const tabs = s.tabs.map((t) => (t.workspaceId && ids.has(t.workspaceId) ? t : { ...t, workspaceId: activeWorkspaceId }));
  workspaces = workspaces.map((w) => {
    const own = tabs.filter((t) => t.workspaceId === w.id);
    const activeTabId = own.some((t) => t.id === w.activeTabId) ? w.activeTabId : (own[0]?.id ?? null);
    return activeTabId === w.activeTabId ? w : { ...w, activeTabId };
  });
  const activeTabId = workspaces.find((w) => w.id === activeWorkspaceId)!.activeTabId;
  return { ...s, tabs, workspaces, activeWorkspaceId, activeTabId };
}

export const PersistedStateSchema = PersistedStateObjectSchema.transform(normalizeWorkspaces);

/**
 * A new window, created by main (`windows:create`). The page picks the id (so it can prepare the pane's placement)
 * and sends the window's tab, which main adds when it does not have it yet.
 */
export const WindowCreateSchema = z
  .object({
    id: IdSchema,
    tab: TabSchema.omit({ layout: true }),
    cwd: posixAbsPath(4096),
    title: TitleSchema,
    projectKey: z.string().max(40).optional(),
    parentWinId: IdSchema.optional(),
  })
  .strict();
export type WindowCreate = z.infer<typeof WindowCreateSchema>;

/** What the page gets from `state.get()`. */
export type PublicState = {
  tabs: Tab[];
  windows: Win[];
  activeTabId: string | null;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  settings: Settings;
  home: string;
  /** First run: `~/dev` when it exists and no work folder is set, else null. */
  suggestedRoot: string | null;
};
