import { z } from 'zod';
import { posixAbsPath } from './paths';
import { ColorSchema } from './state';
import { KEY_RE } from './meta';
import type { Win } from './state';
import type { WinStatus } from './status';

/**
 * The app's built-in projects, used when no provider is active. Stored in `userData/projects.json`.
 * Pure: the schema, the action rules, the grouping and Next's ordering, unit-tested in tests/unit/projects.test.ts.
 */

export const BUILTIN_STATUSES = ['active', 'parked', 'done', 'archived'] as const;
export type BuiltinStatus = (typeof BUILTIN_STATUSES)[number];

/** A slug typed as a key becomes `NOJIRA-<slug>`: the same vocabulary as META and launch files. */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const JIRA_KEY_RE = /^[A-Z][A-Z0-9]{0,15}-[0-9A-Z]{1,20}$/;

/** `ABC-12` stays, `abc-12` → `ABC-12` (the part after the dash starts with a digit), `my-thing` → `NOJIRA-my-thing`. */
export function normalizeKey(raw: string): string | null {
  const t = raw.trim();
  if (KEY_RE.test(t)) return t;
  if (/^[a-z][a-z0-9]{0,15}-[0-9][0-9a-z]{0,19}$/i.test(t) && KEY_RE.test(t.toUpperCase())) return t.toUpperCase();
  return slugKey(t);
}

/** Always `NOJIRA-<slug>` (a folder name in the import is never read as a Jira key); null when nothing is left. */
export function slugKey(raw: string): string | null {
  const slug = raw
    .trim()
    .replace(/^nojira-/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 61)
    .replace(/-+$/, '');
  return slug && SLUG_RE.test(slug) ? `NOJIRA-${slug}` : null;
}

const AbsPath = posixAbsPath();

export const BuiltinProjectSchema = z
  .object({
    key: z.string().regex(KEY_RE),
    title: z.string().trim().min(1).max(200),
    repos: z.array(AbsPath).max(20).default([]),
    jiraKey: z.string().regex(JIRA_KEY_RE).optional(),
    docsDir: AbsPath.optional(),
    status: z.enum(BUILTIN_STATUSES).default('active'),
    color: ColorSchema.optional(),
    createdAt: z.string().max(40),
  })
  .strip();
export type BuiltinProject = z.infer<typeof BuiltinProjectSchema>;

/** What the page sends to add or edit (createdAt and status are main's). */
export const ProjectInputSchema = z
  .object({
    key: z.string().min(1).max(80),
    title: z.string().trim().min(1).max(200),
    repos: z.array(AbsPath).max(20),
    jiraKey: z.string().max(40).optional(),
    docsDir: z.string().max(1024).optional(),
    color: ColorSchema.optional(),
    status: z.enum(BUILTIN_STATUSES).optional(),
  })
  .strip();
export type ProjectInput = z.infer<typeof ProjectInputSchema>;

export const ProjectsFileSchema = z
  .object({
    version: z.literal(1),
    projects: z.array(BuiltinProjectSchema).max(500),
  })
  .strip();
export type ProjectsFile = z.infer<typeof ProjectsFileSchema>;

export type ProjectsResult = { ok: true; projects: BuiltinProject[] } | { ok: false; error: string };

/* ---- Import without a provider ---- */

export const IMPORT_SOURCES = ['plans', 'orchestrator', 'sessions', 'jira'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
export const IMPORT_SOURCE_LABELS: Readonly<Record<ImportSource, string>> = {
  plans: 'Claude plan folder',
  orchestrator: 'orchestrator repo',
  sessions: 'recent Claude sessions',
  jira: 'Jira sprint',
};

export type ImportCandidate = {
  key: string;
  title: string;
  status: BuiltinStatus;
  sources: ImportSource[];
  /** Shown beside the source: a handoff date, a session time. */
  detail: string | null;
  repos: string[];
  docsDir: string | null;
  jiraKey: string | null;
};

export const JiraHintSchema = z.array(z.object({ key: z.string().regex(JIRA_KEY_RE), title: z.string().max(300) }).strip()).max(200);

/* ---- Groups and actions ---- */

export const BUILTIN_GROUP_IDS = ['needs', 'active', 'parked', 'done', 'archived'] as const;
export type BuiltinGroupId = (typeof BUILTIN_GROUP_IDS)[number];
export const BUILTIN_GROUP_TITLES: Readonly<Record<BuiltinGroupId, string>> = {
  needs: 'Needs you',
  active: 'Active',
  parked: 'Parked',
  done: 'Done',
  archived: 'Archived',
};

/** The windows of a project: its tab's (`projectKey`), or a Claude session named `<KEY> · …` or `<KEY>`. */
export function projectWindows(key: string, windows: readonly Win[]): Win[] {
  return windows.filter((w) => w.projectKey === key || (w.claude && (w.claude.name === key || w.claude.name.startsWith(`${key} · `))));
}

export type StatusOf = (winId: string) => WinStatus | undefined;

const LIVE: ReadonlySet<WinStatus | undefined> = new Set<WinStatus | undefined>(['busy', 'idle', 'needs-you', 'starting']);
export function isLive(s: WinStatus | undefined): boolean {
  return LIVE.has(s);
}

function newest(wins: readonly Win[]): Win | null {
  return [...wins].sort((a, b) => (b.claude?.startedAt ?? '').localeCompare(a.claude?.startedAt ?? ''))[0] ?? null;
}

export type ProjectContext = {
  /** The project's live orchestrator window (`<KEY> · orch`), or null. */
  orch: Win | null;
  /** The newest live Claude window of the project, or null. */
  live: Win | null;
  /** The newest Claude window that has ended but can be resumed, or null. */
  resumable: Win | null;
  needsYou: boolean;
};

export function projectContext(key: string, windows: readonly Win[], statusOf: StatusOf, canResume: (w: Win) => boolean): ProjectContext {
  const claude = projectWindows(key, windows).filter((w) => w.kind === 'claude' && w.claude);
  const live = claude.filter((w) => isLive(statusOf(w.id)));
  return {
    orch: newest(live.filter((w) => w.claude!.name === `${key} · orch`)),
    live: newest(live),
    resumable: newest(claude.filter((w) => !isLive(statusOf(w.id)) && canResume(w))),
    needsYou: live.some((w) => statusOf(w.id) === 'needs-you'),
  };
}

export function builtinGroupOf(p: BuiltinProject, ctx: ProjectContext): BuiltinGroupId {
  if (p.status !== 'active') return p.status;
  return ctx.needsYou ? 'needs' : 'active';
}

export type BuiltinAction =
  | { id: 'focus'; label: 'Focus'; primary: boolean; winId: string }
  | { id: 'continue'; label: 'Continue'; primary: boolean; winId: string; resume: boolean }
  | { id: 'start'; label: 'Start'; primary: boolean }
  | { id: 'done' | 'parked' | 'archived' | 'active'; label: string; primary: false }
  | { id: 'edit' | 'delete'; label: string; primary: false };

/**
 * One main button: **Focus** when the orchestrator's window is live, else **Continue** (focus the newest
 * live window, or resume the newest ended one), else **Start**. Then Done / Park / Archive (or Reopen when closed),
 * Edit, Delete.
 */
export function builtinActions(p: BuiltinProject, ctx: ProjectContext): BuiltinAction[] {
  const out: BuiltinAction[] = [];
  const closed = p.status === 'done' || p.status === 'archived';
  if (!closed) {
    if (ctx.orch) out.push({ id: 'focus', label: 'Focus', primary: true, winId: ctx.orch.id });
    else if (ctx.live) out.push({ id: 'continue', label: 'Continue', primary: true, winId: ctx.live.id, resume: false });
    else if (ctx.resumable) out.push({ id: 'continue', label: 'Continue', primary: true, winId: ctx.resumable.id, resume: true });
    else out.push({ id: 'start', label: 'Start', primary: true });
    if (p.status !== 'done') out.push({ id: 'done', label: 'Done', primary: false });
    if (p.status !== 'parked') out.push({ id: 'parked', label: 'Park', primary: false });
    out.push({ id: 'archived', label: 'Archive', primary: false });
  } else {
    out.push({ id: 'active', label: 'Reopen', primary: false });
    if (p.status !== 'archived') out.push({ id: 'archived', label: 'Archive', primary: false });
  }
  if (p.status === 'parked') out.push({ id: 'active', label: 'Reopen', primary: false });
  out.push({ id: 'edit', label: 'Edit', primary: false }, { id: 'delete', label: 'Delete', primary: false });
  return out;
}

/** Start's prefill: the first repo, `<KEY> · orch` when it has a docs folder (it orchestrates), else `· main`. */
export function startPrefill(p: BuiltinProject): { cwd: string | null; name: string; key: string } {
  return { cwd: p.repos[0] ?? null, name: `${p.key} · ${p.docsDir ? 'orch' : 'main'}`, key: p.key };
}

export type BuiltinGroup = { id: BuiltinGroupId; title: string; projects: BuiltinProject[] };

/** Every group in order; inside one, newest first, then key. */
export function groupBuiltin(projects: readonly BuiltinProject[], ctxOf: (p: BuiltinProject) => ProjectContext): BuiltinGroup[] {
  const by = new Map<BuiltinGroupId, BuiltinProject[]>(BUILTIN_GROUP_IDS.map((g) => [g, []]));
  for (const p of projects) by.get(builtinGroupOf(p, ctxOf(p)))!.push(p);
  return BUILTIN_GROUP_IDS.map((id) => ({
    id,
    title: BUILTIN_GROUP_TITLES[id],
    projects: [...by.get(id)!].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.key.localeCompare(b.key)),
  }));
}

/* ---- Next ---- */

export type NextItem = {
  id: string;
  key: string | null;
  title: string;
  reason: string;
  act:
    | { kind: 'focus'; winId: string }
    | { kind: 'resume'; winId: string }
    | { kind: 'start-builtin'; key: string }
    | { kind: 'add-jira'; key: string; title: string }
    | { kind: 'meta-start'; key: string };
};

export type NextInput = {
  windows: readonly Win[];
  statusOf: StatusOf;
  canResume: (w: Win) => boolean;
  builtin: readonly BuiltinProject[];
  jira: readonly { key: string; title: string }[];
};

/**
 * Without a provider: sessions that need you (tab order), then the active built-in projects (live ones first, then
 * resumable, then the rest, newest first), then the sprint's issues not yet in the projects (sprint order).
 */
export function nextItems({ windows, statusOf, canResume, builtin, jira }: NextInput): NextItem[] {
  const out: NextItem[] = [];
  const seen = new Set<string>();
  for (const w of windows) {
    if (statusOf(w.id) !== 'needs-you') continue;
    seen.add(w.id);
    out.push({ id: `win:${w.id}`, key: w.projectKey ?? null, title: w.claude?.name ?? w.title, reason: 'needs you', act: { kind: 'focus', winId: w.id } });
  }
  const active = builtin
    .filter((p) => p.status === 'active')
    .map((p) => ({ p, ctx: projectContext(p.key, windows, statusOf, canResume) }))
    .filter(({ ctx }) => !(ctx.needsYou && ctx.live && seen.has(ctx.live.id)));
  const rank = (c: ProjectContext) => (c.orch || c.live ? 0 : c.resumable ? 1 : 2);
  active.sort((a, b) => rank(a.ctx) - rank(b.ctx) || b.p.createdAt.localeCompare(a.p.createdAt) || a.p.key.localeCompare(b.p.key));
  for (const { p, ctx } of active) {
    const w = ctx.orch ?? ctx.live;
    if (w) out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'running: focus', act: { kind: 'focus', winId: w.id } });
    else if (ctx.resumable) out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'continue: resume the last session', act: { kind: 'resume', winId: ctx.resumable.id } });
    else out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'start', act: { kind: 'start-builtin', key: p.key } });
  }
  const known = new Set(builtin.flatMap((p) => [p.key, p.jiraKey ?? '']));
  for (const i of jira) {
    if (known.has(i.key)) continue;
    out.push({ id: `j:${i.key}`, key: i.key, title: i.title, reason: 'in your sprint: add to projects', act: { kind: 'add-jira', key: i.key, title: i.title } });
  }
  return out;
}

/** With META (the provider): needs you, then continue (running / waiting), then can start, each by META's rank. */
export function nextFromMeta(
  projects: readonly { key: string; title: string; status: string; needsYou: string | null; rank: number | null; orchestratorSession: string | null }[],
  orchWin: (session: string | null) => string | null,
): NextItem[] {
  const tier = (p: (typeof projects)[number]) =>
    p.needsYou ? 0 : p.status === 'running' || p.status === 'waiting' ? 1 : ['candidate', 'planning', 'ready'].includes(p.status) ? 2 : -1;
  return projects
    .filter((p) => tier(p) >= 0)
    .sort((a, b) => tier(a) - tier(b) || (a.rank || Number.MAX_SAFE_INTEGER) - (b.rank || Number.MAX_SAFE_INTEGER) || a.key.localeCompare(b.key))
    .map((p) => {
      const win = orchWin(p.orchestratorSession);
      const reason = p.needsYou ? `needs you: ${p.needsYou}` : tier(p) === 1 ? 'continue' : 'can start';
      return {
        id: `m:${p.key}`,
        key: p.key,
        title: p.title,
        reason,
        act: win ? { kind: 'focus' as const, winId: win } : { kind: 'meta-start' as const, key: p.key },
      };
    });
}
