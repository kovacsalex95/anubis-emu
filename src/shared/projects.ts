import { z } from 'zod';
import { posixAbsPath } from './paths';
import { ColorSchema } from './state';
import { KEY_RE } from './meta';
import { orchSessionName } from './sessions';
import type { Win } from './state';
import type { WinStatus } from './status';

/**
 * The app's built-in projects, used when no provider is active. Stored in `userData/projects.json`.
 * Pure: the schema and the keys, unit-tested in tests/unit/projects.test.ts. The page shows them as `Project`s
 * (projectModel.ts), like a provider's.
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

/* ---- Live windows ---- */

/** The windows of a project: its tab's (`projectKey`), or a Claude session named `<KEY> · …` or `<KEY>`. */
export function projectWindows(key: string, windows: readonly Win[]): Win[] {
  return windows.filter((w) => w.projectKey === key || (w.claude && (w.claude.name === key || w.claude.name.startsWith(`${key} · `))));
}

export type StatusOf = (winId: string) => WinStatus | undefined;

const LIVE: ReadonlySet<WinStatus | undefined> = new Set<WinStatus | undefined>(['busy', 'idle', 'needs-you', 'starting']);
export function isLive(s: WinStatus | undefined): boolean {
  return LIVE.has(s);
}

/**
 * Start's prefill: the first repo, and `<KEY> · orch` when it has a docs folder (it orchestrates), else `· main`.
 * A label names a further orchestrator (`<KEY> · orch <label>`), whatever the docs folder.
 */
export function startPrefill(p: Pick<BuiltinProject, 'key' | 'repos' | 'docsDir'>, label: string | null = null): { cwd: string | null; name: string; key: string } {
  const name = label ? orchSessionName(p.key, label) : `${p.key} · ${p.docsDir ? 'orch' : 'main'}`;
  return { cwd: p.repos[0] ?? null, name, key: p.key };
}
