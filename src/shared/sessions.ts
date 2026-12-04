import { z } from 'zod';
import { NAME_RE } from './launch';
import { KEY_RE, LaunchFileSchema } from './meta';

/**
 * Roles from session names (see the META README). The name is the Claude session name (`-n`), not the
 * window title (a rename does not change the role).
 */
export const ROLES = ['meta', 'orch', 'plan', 'worker', 'review', 'shell', 'other'] as const;
export type Role = (typeof ROLES)[number];
export type ParsedRole = { role: Role; key: string | null; id: string | null };

/** A job id (`13-A`, `12`), the same pattern as META's `after`. */
export const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
/** `<KEY> · ` with the middle dot META's names use; one or more spaces either side are accepted. */
const NAME_FORM = /^(\S+) +· +(orch|plan|w|review)(?: +(\S+))?$/u;

/**
 * The label of a project's further orchestrator (`<KEY> · orch <label>`): a short word or number. The first
 * orchestrator has none (decisions.md "Several orchestrators").
 */
export const ORCH_LABEL_RE = /^[a-z0-9-]{1,20}$/;

/** `<KEY> · orch`, or `<KEY> · orch <label>`. */
export function orchSessionName(key: string, label: string | null): string {
  return label ? `${key} · orch ${label}` : `${key} · orch`;
}

/**
 * `META` → meta, `<KEY> · orch|plan`, `<KEY> · orch <label>` (orch, the label as `id`), `<KEY> · w <id>`,
 * `<KEY> · review <n>`; anything else → other.
 */
export function parseRole(name: string | null | undefined): ParsedRole {
  const n = (name ?? '').trim();
  if (n === 'META') return { role: 'meta', key: null, id: null };
  const m = NAME_FORM.exec(n);
  if (!m || !KEY_RE.test(m[1]!)) return { role: 'other', key: null, id: null };
  const key = m[1]!;
  const kind = m[2]!;
  const id = m[3] ?? null;
  if (kind === 'orch' && id !== null) return ORCH_LABEL_RE.test(id) ? { role: 'orch', key, id } : { role: 'other', key: null, id: null };
  if (kind === 'orch' || kind === 'plan') return id === null ? { role: kind, key, id: null } : { role: 'other', key: null, id: null };
  if (id === null || !JOB_ID_RE.test(id)) return { role: 'other', key: null, id: null };
  return { role: kind === 'w' ? 'worker' : 'review', key, id };
}

/** The role of a window: no Claude session → shell; else from the session name. */
export function roleOfWin(win: { kind: 'claude' | 'shell'; claude?: { name: string } | undefined }): ParsedRole {
  if (!win.claude) return { role: 'shell', key: null, id: null };
  return parseRole(win.claude.name);
}

/**
 * A worker launch file (decisions.md "Worker launch files"): META's contract plus the optional `note` (one line, ≤200),
 * `after`, and `orchestrator` (the session name of the orchestrator that wrote it: `<KEY> · orch[ <label>]`).
 */
export const WorkerLaunchFileSchema = LaunchFileSchema.extend({
  note: z
    .string()
    .min(1)
    .max(200)
    .refine((s) => !/[\r\n]/.test(s), 'one line')
    .optional(),
  after: z.string().regex(JOB_ID_RE).optional(),
  orchestrator: z.string().regex(NAME_RE).optional(),
});

/** A ready job: an unhandled launch file, a ghost node in the tree. */
export type ReadyJob = {
  /** The launch file's absolute path: the job's id. */
  file: string;
  /** `worker`: under a project's `docs` (an orchestrator wrote it); `meta`: META's own `/start` card. */
  source: 'worker' | 'meta';
  key: string;
  name: string;
  cwd: string;
  promptPath: string | null;
  worktree: string | null;
  permissionMode: string;
  createdAt: string | null;
  note: string | null;
  after: string | null;
  /** The project's first orchestrator from its snapshot (worker jobs only), or null. */
  orchestratorSession: string | null;
  /** The orchestrator that wrote the file (its `orchestrator` field), or null: the job then goes under the first. */
  orchestrator: string | null;
  /** Set when the file does not validate: the ghost can only be dismissed. */
  error?: string;
};
