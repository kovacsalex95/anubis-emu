import { z } from 'zod';
import { NAME_RE } from './launch';
import { posixAbsPath } from './paths';
import { KEY_RE, KeySchema, type LaunchCard } from './meta';

/** A provider is an outside program (a folder with `anubis-provider.json`) the user chose to trust. */
export const MANIFEST_NAME = 'anubis-provider.json';
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_PROVIDERS = 10;

/** Limits for running a provider command. */
export const SNAPSHOT_TIMEOUT_MS = 20_000;
export const ACTION_TIMEOUT_MS = 60_000;
export const MAX_STDOUT_BYTES = 2 * 1024 * 1024;

export const CAPABILITIES = ['projects', 'readyJobs', 'start', 'continue', 'add', 'done', 'park', 'archive', 'next', 'newProject', 'import'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export const ACTIONS = ['start', 'continue', 'add', 'done', 'park', 'archive', 'next', 'newProject', 'import'] as const;
export const ActionNameSchema = z.enum(ACTIONS);
export type ActionName = z.infer<typeof ActionNameSchema>;

/** One argv entry: no NUL, no newline, no `..` path segment (an entry may not leave the provider folder). */
const ArgSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => !/[\0\n\r]/.test(s), 'control characters')
  .refine((s) => !s.split('/').includes('..'), 'leaves the folder');
const ArgvSchema = z.array(ArgSchema).min(1).max(32);

/** A type pattern is anchored (`^…$`) and compiles; Anubis also requires the whole line to match. */
const PatternSchema = z
  .string()
  .min(3)
  .max(300)
  .refine((s) => s.startsWith('^') && s.endsWith('$'), 'not anchored')
  .refine((s) => {
    try {
      new RegExp(s, 'u');
      return true;
    } catch {
      return false;
    }
  }, 'not a regular expression');

/** A path relative to the provider folder that stays inside it. */
const RelDirSchema = z
  .string()
  .max(200)
  .refine((s) => !s.startsWith('/') && !s.split('/').includes('..'), 'leaves the folder');

export const ManifestSchema = z
  .object({
    protocol: z.literal(1),
    name: z.string().min(1).max(40).regex(/^[\p{L}\p{N} ._-]+$/u),
    description: z.string().max(300).default(''),
    commands: z.object({ snapshot: ArgvSchema, action: ArgvSchema }).strip(),
    planner: z
      .object({
        sessionName: z.string().regex(NAME_RE),
        cwd: RelDirSchema.default('.'),
        typePatterns: z.array(PatternSchema).max(30).default([]),
      })
      .strip()
      .optional(),
    /** Unknown capabilities are dropped (a newer provider may name more). */
    capabilities: z
      .array(z.string().max(40))
      .max(40)
      .default([])
      .transform((a) => a.filter((c): c is Capability => (CAPABILITIES as readonly string[]).includes(c))),
  })
  .strip();
export type Manifest = z.infer<typeof ManifestSchema>;

/** True when `line` matches one of the patterns as a whole. One printable line, at most 200 characters. */
export function lineAllowed(line: string, patterns: readonly string[]): boolean {
  if (!/^[\x20-\x7e]{1,200}$/.test(line)) return false;
  return patterns.some((p) => {
    try {
      const m = new RegExp(p, 'u').exec(line);
      return !!m && m.index === 0 && m[0] === line;
    } catch {
      return false;
    }
  });
}

/** Provider text is React text only and cut to a sane length. */
const Text = (max: number) => z.string().transform((s) => (s.length > max ? `${s.slice(0, max)}…` : s));

export const ProviderProjectSchema = z
  .object({
    key: KeySchema,
    title: Text(200).default(''),
    status: Text(20),
    since: Text(40).nullish(),
    priority: z.number().int().nullish(),
    nextStep: Text(400).nullish(),
    waitingOn: z.array(Text(200)).max(50).nullish(),
    needsYou: Text(300).nullish(),
    assignee: Text(120).nullish(),
    reassigned: z.boolean().nullish(),
    docs: posixAbsPath().nullish(),
    /** Older providers: one orchestrator. Read as a one-item `orchestratorSessions`. */
    orchestratorSession: z.string().regex(NAME_RE).nullish(),
    /** Every orchestrator's session name, the first (main) one first. Wins over `orchestratorSession`. */
    orchestratorSessions: z.array(z.string().regex(NAME_RE)).max(20).nullish(),
    repos: z.array(posixAbsPath()).max(50).nullish(),
    canStart: z.enum(['ok', 'warn', 'block']).nullish(),
    canStartReasons: z.array(Text(200)).max(20).nullish(),
  })
  .strip();
export type ProviderProject = z.infer<typeof ProviderProjectSchema>;

/** `snapshot` output. A project that does not parse is dropped and named in `errors`, not the whole snapshot. */
export const ProviderSnapshotSchema = z
  .object({
    protocol: z.literal(1),
    generatedAt: Text(40).nullish(),
    projects: z.array(z.unknown()).max(1000).default([]),
    statuses: z.array(z.string().max(20)).max(30).default([]),
    errors: z.array(z.unknown()).max(500).default([]),
  })
  .strip();

export const ActionInputSchema = z
  .object({
    action: ActionNameSchema,
    key: KeySchema.optional(),
    /** Scalars only; text up to 32 KB (the import sends the sprint and the built-in list as JSON text). */
    args: z.record(z.string().max(40), z.union([z.string().max(32_000), z.number(), z.boolean(), z.null()])).optional(),
  })
  .strict();
export type ActionInput = z.infer<typeof ActionInputSchema>;

export const ListItemSchema = z
  .object({
    key: KeySchema.optional(),
    title: Text(200).default(''),
    reason: Text(300).default(''),
    action: ActionNameSchema,
    /** The import's suggested status and its source (the checklist shows both). */
    status: Text(20).nullish(),
    source: Text(20).nullish(),
  })
  .strip();
export type ListItem = z.infer<typeof ListItemSchema>;

export const ActionResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done'), message: Text(300).default(''), refresh: z.boolean().default(true) }).strip(),
  z.object({ kind: z.literal('type'), line: z.string().max(400) }).strip(),
  z.object({ kind: z.literal('launch'), launchFile: posixAbsPath() }).strip(),
  z.object({ kind: z.literal('list'), items: z.array(ListItemSchema).max(50) }).strip(),
  z.object({ kind: z.literal('error'), message: Text(300) }).strip(),
]);
export type ActionResult = z.infer<typeof ActionResultSchema>;

/** A stored, trusted provider (in `settings.providers`; main writes it, the page never). */
export const ProviderEntrySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
    dir: posixAbsPath(),
    name: z.string().max(40),
    /** SHA-256 per file: the manifest and every file its commands name (paths relative to `dir`). */
    hashes: z.record(z.string().max(512), z.string().regex(/^[0-9a-f]{64}$/)),
    autoSubmit: z.boolean().default(true),
    trustedAt: z.string().max(40),
  })
  .strip();
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

/** What the page sees of a provider. `state` is checked again before every run. */
export type ProviderInfo = {
  id: string;
  dir: string;
  name: string;
  description: string;
  active: boolean;
  autoSubmit: boolean;
  state: 'ok' | 'paused' | 'missing';
  /** `paused`: the files changed since trusted. `missing`: the manifest is gone or broken. */
  changed: string[];
  error: string | null;
  capabilities: Capability[];
  planner: { sessionName: string; typePatterns: string[] } | null;
  /** A META instance older than Anubis's template: "Upgrade available". */
  upgrade: { from: number; to: number } | null;
  /** Shipped with this build (a distribution's bundled provider): trusted by the build, cannot be removed. */
  bundled: boolean;
};

/* ---- Installing and upgrading META ---- */

export type UpgradeChange = { path: string; op: 'add' | 'change' | 'remove' };

export type UpgradePlan =
  | {
      ok: true;
      dir: string;
      from: number;
      to: number;
      /** The code files that change (data paths are never in it). */
      changes: UpgradeChange[];
      /** Code paths with uncommitted changes: the upgrade is refused while any is listed. */
      dirty: string[];
      /** The confirm must carry it: refused when anything changed since this plan. */
      fingerprint: string;
      /** Set when this folder is a trusted provider (it is trusted again after the upgrade). */
      providerId: string | null;
    }
  | { ok: false; error: string };

export type UpgradeResult =
  | { ok: true; from: number; to: number; migrated: string[]; committed: boolean; warning: string | null; providerId: string | null }
  | { ok: false; error: string };

export const InstallInputSchema = z
  .object({
    dir: posixAbsPath(),
    roots: z.array(posixAbsPath()).min(1).max(10),
    /** A host name, or '' for none. */
    jiraSite: z.string().max(253).regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+)?$/i),
    capacity: z.number().int().min(1).max(20),
  })
  .strict();
export type InstallInput = z.infer<typeof InstallInputSchema>;

export type InstallResult = { ok: true; dir: string; id: string; committed: boolean; warning: string | null } | { ok: false; error: string };

export type ProviderPreview =
  | {
      ok: true;
      dir: string;
      name: string;
      description: string;
      commands: { snapshot: string[]; action: string[] };
      planner: { sessionName: string; cwd: string; typePatterns: string[] } | null;
      capabilities: Capability[];
      files: { path: string; sha256: string }[];
      /** SHA-256 over the files and their hashes: the confirm must carry it (refused when anything changed since). */
      fingerprint: string;
      /** Set when this folder is already trusted: the files that differ from what was trusted. */
      changed: string[] | null;
    }
  | { ok: false; error: string };

/** What an action gives the page. */
export type PageActionResult =
  | { ok: true; kind: 'done'; message: string }
  | { ok: true; kind: 'type'; line: string; planner: 'typed' | 'queued' | 'open'; winId?: string; providerName: string }
  | { ok: true; kind: 'launch'; card: LaunchCard }
  | { ok: true; kind: 'list'; items: ListItem[] }
  | { ok: false; error: string };

export type PlannerState = { providerId: string; name: string; queued: number };

export function isKey(s: string): boolean {
  return KEY_RE.test(s);
}
