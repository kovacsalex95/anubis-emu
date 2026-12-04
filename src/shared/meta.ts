import { z } from 'zod';
import { PermissionModeSchema } from './launch';

/** A project key: a Jira key (`PROJ-123`, `XY-9A7B`) or META's `NOJIRA-<slug>` (decisions.md "Project keys"). */
export const KEY_RE = /^(?:NOJIRA-[a-z0-9][a-z0-9-]{0,60}|[A-Z][A-Z0-9]{0,15}-[0-9A-Z]{1,20})$/;
export const KeySchema = z.string().regex(KEY_RE);

/** Text from META is shown as React text only; it is also cut to a sane length here. */
const Text = (max: number) => z.string().transform((s) => (s.length > max ? `${s.slice(0, max)}…` : s));

/**
 * `snapshot.py --json`, only the fields the app uses (unknown fields are dropped).
 * Shape read from META's real output (2026-12-03); META's README is asked to document it.
 */
const SnapProjectSchema = z
  .object({
    key: Text(80),
    title: Text(200).default(''),
    status: Text(20),
    since: Text(40).nullish(),
    next_step: Text(400).nullish(),
    needs_you: Text(300).nullish(),
    priority: z.number().int().nullish(),
    waiting_on: z.array(Text(200)).max(50).nullish(),
    inbox_new: z.array(z.unknown()).nullish(),
    /** The project's docs folder (absolute): the Sessions tree looks for worker launch files under it. */
    docs: Text(1024).nullish(),
    /** The session name of the project's orchestrator, e.g. `PROJ-123 · orch` (older META; still read). */
    orchestrator_session: Text(100).nullish(),
    /** Every orchestrator's session name, the first one first (`PROJ-123 · orch`, `PROJ-123 · orch api`). */
    orchestrator_sessions: z.array(Text(100)).max(20).nullish(),
    /** The display name of the first Jira key's assignee, or null. */
    assignee: Text(120).nullish(),
    /** True when that assignee is someone other than the user. */
    reassigned: z.boolean().nullish(),
  })
  .strip();

const SnapSessionSchema = z
  .object({
    name: Text(100).nullish(),
    project: Text(80).nullish(),
    status: Text(20).nullish(),
    needs_you: z.boolean().nullish(),
  })
  .strip();

export const SnapshotSchema = z
  .object({
    generated_at: Text(40).nullish(),
    projects: z.record(z.string().max(80), SnapProjectSchema),
    sessions: z.array(SnapSessionSchema).max(500).default([]),
    priorities: z
      .object({ items: z.array(z.object({ rank: z.number().int(), key: Text(80) }).strip()).max(200).default([]) })
      .strip()
      .nullish(),
    errors: z.array(z.unknown()).max(500).default([]),
  })
  .strip();
export type Snapshot = z.infer<typeof SnapshotSchema>;

/**
 * A snapshot's orchestrator list: the list when there is one, else the old single name as a one-item list, else
 * none (decisions.md "Several orchestrators"). Empty and repeated names are dropped.
 */
export function orchestratorList(list: readonly string[] | null | undefined, single: string | null | undefined): string[] {
  const names = list && list.length > 0 ? list : single ? [single] : [];
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}

/** What the page gets. */
export type MetaSession = { name: string; status: string; needsYou: boolean };
export type MetaProject = {
  key: string;
  title: string;
  status: string;
  since: string | null;
  nextStep: string | null;
  needsYou: string | null;
  rank: number | null;
  waitingOn: string[];
  inboxNew: number;
  sessions: MetaSession[];
  /** All null when META does not send them. */
  docs: string | null;
  /** The orchestrators' session names, the first one first; empty when none ran. */
  orchestratorSessions: string[];
  /** The project's repositories (absolute), when the source sends them. */
  repos?: string[];
  assignee: string | null;
  reassigned: boolean | null;
  /** Provider only: whether Start is advised, with reasons. */
  canStart?: 'ok' | 'warn' | 'block' | null;
  canStartReasons?: string[];
};

/** Set when the view comes from the active provider's `snapshot` (not from META's folder). */
export type ViewProvider = { id: string; name: string; capabilities: string[]; statuses: string[] };
export type MetaView =
  | { ok: true; generatedAt: string | null; fetchedAt: number; projects: MetaProject[]; errors: string[]; provider?: ViewProvider }
  /** `notConfigured`: no META folder is set; the UI then says nothing about META. */
  | { ok: false; error: string; fetchedAt: number; notConfigured?: boolean };

/**
 * `<prompt>.launch.json` (written by META's `/start` once the user runs the META changes prompt).
 * `worktree` may be null; `permissionMode` never allows bypass (the enum has no such value).
 */
export const LaunchFileSchema = z
  .object({
    version: z.literal(1),
    key: KeySchema,
    cwd: z.string().startsWith('/').max(1024),
    name: z.string().max(60),
    promptPath: z.string().startsWith('/').max(1024).nullish(),
    worktree: z.string().max(41).nullish(),
    permissionMode: PermissionModeSchema.nullish(),
    createdAt: z.string().max(40).nullish(),
  })
  .strip();

export type LaunchCard = {
  /** The launch file's absolute path: the card's id. */
  file: string;
  key: string;
  name: string;
  cwd: string;
  promptPath: string | null;
  worktree: string | null;
  permissionMode: string;
  createdAt: string | null;
  /** Set when the file or its launch does not validate: the card can only be dismissed. */
  error?: string;
};

export type StartViaMetaResult =
  | { ok: true; winId: string }
  | { ok: false; error: string; winId?: string }
  /** No running META session: the page opens (or reuses) a META window and launches `claude -n META`. */
  | { ok: false; needLaunch: true; winId?: string; spec: { cwd: string; name: 'META' } };
