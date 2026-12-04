import { z } from 'zod';
import { PermissionModeSchema } from './launch';

/**
 * A distribution: a folder, given at build time (`ANUBIS_DISTRIBUTION=/abs/path`), that brands and presets a build of
 * the app without changing its code. Its `distribution.json` is parsed with `DistributionFileSchema`; the build stages
 * what it names (`scripts/distribution.ts`) and compiles the resolved values into the app (`ResolvedDistribution`).
 * No distribution: `DEFAULT_DISTRIBUTION`, which is the app as it is.
 */

/** Lower-case words joined by dashes: the package and executable name, and the name of every data folder. */
export const DistNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
  .min(2)
  .max(40);

/** A path inside the distribution folder: relative, POSIX, no `..`. */
export const DistRelPathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === '.' || s === ''), 'must be a relative path inside the distribution folder');

/** A folder for the settings preset: absolute, or `~/…` (the home of the shells' world). */
const PresetDirSchema = z
  .string()
  .max(1024)
  .regex(/^(\/|~\/|~$)/, 'must be absolute or start with ~/')
  .refine((p) => !p.split('/').includes('..'), 'must not contain ..');

/** A Jira site's host name, as Settings → Jira takes it. */
const SiteSchema = z
  .string()
  .max(253)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+)$/i, 'must be a host name such as your-site.atlassian.net');

/** Defaults for a fresh profile. A value stored in the profile always wins over these. */
export const SettingsPresetSchema = z
  .object({
    workspaceRoots: z.array(PresetDirSchema).min(1).max(20).optional(),
    jiraSite: SiteSchema.optional(),
    autoEnter: z.boolean().optional(),
    defaultPermissionMode: PermissionModeSchema.optional(),
  })
  .strict();
export type SettingsPreset = z.infer<typeof SettingsPresetSchema>;

/** `distribution.json`. Every field but `name` is optional; a missing one keeps the app's own value. */
export const DistributionFileSchema = z
  .object({
    /** Package, product and executable name; also the data folders' name (userData, the hook's, the events log's). */
    name: DistNameSchema,
    /** The name people see: window title, desktop entry, dialogs. */
    title: z.string().min(1).max(40).regex(/^[^\n\r<>]+$/).optional(),
    /** Reverse-DNS application id (macOS bundle id, Windows AppUserModelID). */
    appId: z
      .string()
      .max(120)
      .regex(/^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9][a-zA-Z0-9-]*)+$/)
      .optional(),
    /** One line for the desktop entry and the package. */
    description: z.string().min(1).max(200).regex(/^[^\n\r]+$/).optional(),
    /** A square PNG (512 px or more), relative to the distribution folder. */
    icon: DistRelPathSchema.refine((p) => p.toLowerCase().endsWith('.png'), 'must be a .png file').optional(),
    /** A line shown in Settings → General → About. */
    about: z.string().min(1).max(300).regex(/^[^\n\r]+$/).optional(),
    /** An https link shown beside it ("Help"). */
    helpUrl: z
      .string()
      .max(500)
      .url()
      .refine((u) => u.startsWith('https://'), 'must be an https link')
      .optional(),
    settings: SettingsPresetSchema.optional(),
    /** Provider folders shipped in the build and offered, trusted, in Settings → Providers. */
    providers: z.array(DistRelPathSchema).max(5).optional(),
    meta: z
      .object({
        /**
         * A folder laid over the META template (same layout as the template). Only paths the template's
         * MANIFEST.code lists as code may be given; `config.example.toml` here presets every new install's config.
         */
        overlay: DistRelPathSchema,
      })
      .strict()
      .optional(),
  })
  .strict();
export type DistributionFile = z.infer<typeof DistributionFileSchema>;

/** What the app is built with (compiled in). Paths are not: staged files sit at fixed places beside the app. */
export const ResolvedDistributionSchema = z
  .object({
    name: DistNameSchema,
    title: z.string().min(1).max(40),
    appId: z.string().max(120),
    description: z.string().max(200),
    about: z.string().max(300),
    helpUrl: z.string().max(500),
    settings: SettingsPresetSchema,
    /** The bundled providers' folder names under the staged `providers/` folder. */
    providers: z.array(DistNameSchema).max(5),
    /** True when the META template was staged with an overlay (it is then read from the staged folder). */
    metaStaged: z.boolean(),
  })
  .strict();
export type ResolvedDistribution = z.infer<typeof ResolvedDistributionSchema>;

export const DEFAULT_DISTRIBUTION: ResolvedDistribution = Object.freeze({
  name: 'anubis-emu',
  title: 'Anubis',
  appId: 'io.github.kovacsalex95.anubis-emu',
  description: 'Terminal workspace for Claude Code sessions',
  about: '',
  helpUrl: '',
  settings: {},
  providers: [],
  metaStaged: false,
}) as ResolvedDistribution;

/** The folder name a bundled provider is staged under: its folder's last part, made a valid name. */
export function bundledProviderName(rel: string): string {
  const base = rel.split('/').pop() ?? '';
  const n = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^[0-9-]+/, '');
  return n.length >= 2 ? n.slice(0, 40).replace(/-+$/, '') : `provider-${n || 'x'}`;
}

/** `~` and `~/…` against `home` (a shell path); anything else as it is. */
export function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return `${home.replace(/\/+$/, '')}/${p.slice(2)}`;
  return p;
}

/** The preset's work folders that exist (`isDir`), expanded and without duplicates. None: an empty list. */
export function presetRoots(preset: SettingsPreset, home: string, isDir: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (const raw of preset.workspaceRoots ?? []) {
    const p = expandHome(raw, home).replace(/\/+$/, '') || '/';
    if (!out.includes(p) && isDir(p)) out.push(p);
  }
  return out;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Lays the preset under a raw state.json (before it is parsed): a settings field the file does not hold takes the
 * preset's value; one it holds (even an empty list) is kept. `roots`: the preset's existing work folders.
 */
export function applySettingsPreset(raw: unknown, preset: SettingsPreset, roots: readonly string[]): unknown {
  if (!isObj(raw)) return raw;
  const settings: Obj = isObj(raw.settings) ? { ...raw.settings } : {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(settings, k);
  // An old profile's single `devRoot` becomes its work folders (migrateSettings): it counts as stored.
  if (!has('workspaceRoots') && !has('devRoot') && roots.length > 0) settings.workspaceRoots = [...roots];
  if (!has('autoEnter') && preset.autoEnter !== undefined) settings.autoEnter = preset.autoEnter;
  if (!has('defaultPermissionMode') && preset.defaultPermissionMode !== undefined) settings.defaultPermissionMode = preset.defaultPermissionMode;
  if (preset.jiraSite !== undefined) {
    const jira: Obj = isObj(settings.jira) ? { ...settings.jira } : {};
    if (!Object.prototype.hasOwnProperty.call(jira, 'site')) jira.site = preset.jiraSite;
    settings.jira = jira;
  }
  return { ...raw, settings };
}
