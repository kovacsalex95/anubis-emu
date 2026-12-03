import { z } from 'zod';
import { IdSchema } from './ids';
import { LaunchSpecSchema, PermissionModeSchema, UUID_RE, NAME_RE } from './launch';

/** Eight colours readable on the dark theme. */
export const COLORS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'] as const;
export const ColorSchema = z.enum(COLORS);
export type Color = z.infer<typeof ColorSchema>;

export const TitleSchema = z.string().min(1).max(60);

/** dockview's own JSON: opaque to main, bounded in size by the save handler. */
export const LayoutSchema = z.unknown();

/** A manual position in the Sessions tree: page-writable, layout-like. */
export const OrderSchema = z.number().int().min(0).max(1_000_000);

export const TabSchema = z
  .object({
    id: IdSchema,
    title: TitleSchema,
    color: ColorSchema,
    projectKey: z.string().max(40).optional(),
    layout: LayoutSchema.optional(),
    /** Manual order in the Sessions tree; unset = creation order. */
    order: OrderSchema.optional(),
    /** Collapsed in the Sessions tree. */
    collapsed: z.boolean().optional(),
  })
  .strip();
export type Tab = z.infer<typeof TabSchema>;

export const ClaudeInfoSchema = z
  .object({
    sessionId: z.string().regex(UUID_RE),
    name: z.string().regex(NAME_RE),
    lastLaunch: LaunchSpecSchema,
    startedAt: z.string().max(40),
    /** A claude process was seen for this session (so Resume makes sense). */
    seen: z.boolean().optional(),
    /**
     * A turn ran in this session (agents said `busy`, or META's hook wrote a `Stop` for it). Claude Code keeps
     * no conversation for a session that never had a turn, so Resume needs this.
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
    color: ColorSchema.optional(),
    kind: z.enum(['claude', 'shell']),
    cwd: z.string().startsWith('/').max(4096),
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
    baseUrlMode: z.enum(['site', 'gateway']).default('site'),
    cloudId: z.string().max(100).default(''),
    /** Issue keys the user hid in the Jira view; pruned there when a key leaves the sprint. */
    hidden: z.array(z.string().max(40)).max(500).catch([]).default([]),
  })
  .strip();

export const VIEWS = ['sessions', 'projects', 'jira'] as const;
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

/** Settings the page may change with `settings:set`. Jira settings go through their own handler. */
export const SettingsPatchSchema = z
  .object({
    devRoot: z.string().startsWith('/').max(1024),
    metaRoot: z.string().startsWith('/').max(1024),
    autoEnter: z.boolean(),
    defaultPermissionMode: PermissionModeSchema,
    notifications: z.boolean(),
    ui: UiSettingsPatchSchema,
    projects: ProjectsSettingsPatchSchema,
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

/** The user's home directory where it is known (main); the renderer never builds settings from defaults. */
const HOME = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HOME || '/home/user';
export const DEFAULT_DEV_ROOT = `${HOME}/dev`;
export const DEFAULT_META_ROOT = `${HOME}/dev/orchestrator`;

export const SettingsSchema = z
  .object({
    devRoot: z.string().startsWith('/').max(1024).default(DEFAULT_DEV_ROOT),
    metaRoot: z.string().startsWith('/').max(1024).default(DEFAULT_META_ROOT),
    autoEnter: z.boolean().default(false),
    defaultPermissionMode: PermissionModeSchema.default('auto'),
    notifications: z.boolean().default(true),
    jira: JiraSettingsSchema.default(() => JiraSettingsSchema.parse({})),
    ui: UiSettingsSchema.catch(() => UiSettingsSchema.parse({})).default(() => UiSettingsSchema.parse({})),
    projects: ProjectsSettingsSchema.catch(() => ProjectsSettingsSchema.parse({})).default(() => ProjectsSettingsSchema.parse({})),
  })
  .strip();
export type Settings = z.infer<typeof SettingsSchema>;

/** What the page may send back: layout, names, colours. `claude` and `kind` are main's (merged in main). */
export const LayoutSaveSchema = z
  .object({
    tabs: z.array(TabSchema).max(50),
    windows: z
      .array(WinSchema.omit({ claude: true, kind: true }).extend({ kind: z.enum(['claude', 'shell']).optional() }))
      .max(200),
    activeTabId: IdSchema.nullable(),
  })
  .strip();
export type LayoutSave = z.infer<typeof LayoutSaveSchema>;

/** state.json on disk. `secrets` never leaves main. */
export const PersistedStateSchema = z
  .object({
    version: z.literal(1),
    tabs: z.array(TabSchema).default([]),
    windows: z.array(WinSchema).default([]),
    activeTabId: IdSchema.nullable().default(null),
    settings: SettingsSchema.default(() => SettingsSchema.parse({})),
    handledLaunchFiles: z.array(z.string().max(1024)).max(5000).default([]),
    secrets: z
      .object({ jiraToken: z.string().max(10_000).optional() })
      .strip()
      .default({}),
  })
  .strip();
export type PersistedState = z.infer<typeof PersistedStateSchema>;

/** What the page gets from `state.get()`. */
export type PublicState = {
  tabs: Tab[];
  windows: Win[];
  activeTabId: string | null;
  settings: Settings;
  home: string;
};
