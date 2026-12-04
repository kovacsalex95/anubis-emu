/**
 * Build-time side of a distribution (see src/shared/distribution.ts and the README's "Distributions").
 * `prepareDistribution` runs when the build config loads (electron.vite.config.ts): with `ANUBIS_DISTRIBUTION` set it
 * validates the folder and stages what it names into `out/distribution/`; without it, it removes that folder, so the
 * build is the app's own. electron-builder (electron-builder.ts) then reads `out/distribution/resolved.json`.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  DEFAULT_DISTRIBUTION,
  DistributionFileSchema,
  ResolvedDistributionSchema,
  bundledProviderName,
  type DistributionFile,
  type ResolvedDistribution,
} from '../src/shared/distribution';
import { MANIFEST_NAME, ManifestSchema } from '../src/shared/provider';

export const ENV_VAR = 'ANUBIS_DISTRIBUTION';
export const FILE_NAME = 'distribution.json';
/** Staged files, relative to the app root. electron-builder copies this folder to `resources/distribution`. */
export const STAGE_REL = join('out', 'distribution');

const SKIP = new Set(['__pycache__', '.pytest_cache', '.venv', 'node_modules', '.git', '.DS_Store']);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class DistributionError extends Error {}

function fail(msg: string): never {
  throw new DistributionError(`distribution: ${msg}`);
}

/** Reads and validates `<dir>/distribution.json`. */
export function readDistributionFile(dir: string): DistributionFile {
  const file = join(dir, FILE_NAME);
  if (!existsSync(file)) fail(`no ${FILE_NAME} in ${dir}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`${FILE_NAME} is not valid JSON (${(err as Error).message})`);
  }
  const p = DistributionFileSchema.safeParse(raw);
  if (!p.success) {
    const i = p.error.issues[0];
    fail(`${FILE_NAME}: ${i ? `${i.path.join('.') || 'file'}: ${i.message}` : 'invalid'}`);
  }
  return p.data;
}

/** A regular file or folder inside `dir` (no symlinks on the way). */
function inside(dir: string, rel: string, kind: 'file' | 'dir'): string {
  let cur = dir;
  for (const part of rel.split('/')) {
    cur = join(cur, part);
    const st = existsSync(cur) ? lstatSync(cur) : null;
    if (!st) fail(`${rel} does not exist in the distribution folder`);
    if (st.isSymbolicLink()) fail(`${rel}: symbolic links are not allowed`);
  }
  const st = lstatSync(cur);
  if (kind === 'file' && !st.isFile()) fail(`${rel} is not a file`);
  if (kind === 'dir' && !st.isDirectory()) fail(`${rel} is not a folder`);
  return cur;
}

/** Files under `base` (relative, POSIX), sorted; caches skipped; symlinks refused. */
function walk(base: string, rel = ''): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(base, rel)).sort()) {
    if (SKIP.has(n)) continue;
    const r = rel ? `${rel}/${n}` : n;
    const st = lstatSync(join(base, r));
    if (st.isSymbolicLink()) fail(`${r}: symbolic links are not allowed`);
    if (st.isDirectory()) out.push(...walk(base, r));
    else if (st.isFile()) out.push(r);
  }
  return out;
}

function copyTree(from: string, to: string): void {
  for (const f of walk(from)) {
    mkdirSync(join(to, f, '..'), { recursive: true });
    copyFileSync(join(from, f), join(to, f));
  }
}

/** `code <path>` entries of the META template's MANIFEST.code (a folder ends with `/`). */
function codePaths(metaSrc: string): string[] {
  const out: string[] = [];
  for (const raw of readFileSync(join(metaSrc, 'MANIFEST.code'), 'utf8').split('\n')) {
    const m = /^code\s+(\S+)$/.exec(raw.trim());
    if (m) out.push(m[1]!);
  }
  return out;
}

/** May the overlay replace or add this template path? Only code paths, and never the template's version. */
export function overlayAllowed(rel: string, code: readonly string[]): boolean {
  if (rel === '.meta-version') return false;
  return code.some((c) => (c.endsWith('/') ? rel.startsWith(c) : rel === c));
}

function stageIcon(dir: string, rel: string, stage: string): void {
  const src = inside(dir, rel, 'file');
  const head = readFileSync(src).subarray(0, 24);
  if (head.length < 24 || !head.subarray(0, 8).equals(PNG_MAGIC)) fail(`${rel} is not a PNG file`);
  const w = head.readUInt32BE(16);
  const h = head.readUInt32BE(20);
  if (w !== h || w < 256) fail(`${rel} must be square and at least 256 px (it is ${w}×${h}); 512 px or more is best`);
  copyFileSync(src, join(stage, 'icon.png'));
}

function stageProviders(dir: string, rels: readonly string[], stage: string): string[] {
  const names: string[] = [];
  for (const rel of rels) {
    const src = inside(dir, rel, 'dir');
    const name = bundledProviderName(rel);
    if (names.includes(name)) fail(`two bundled providers would both be named ${name}`);
    const manifest = join(src, MANIFEST_NAME);
    if (!existsSync(manifest)) fail(`${rel} has no ${MANIFEST_NAME}`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifest, 'utf8'));
    } catch {
      fail(`${rel}/${MANIFEST_NAME} is not valid JSON`);
    }
    const p = ManifestSchema.safeParse(raw);
    if (!p.success) fail(`${rel}/${MANIFEST_NAME}: ${p.error.issues[0]?.message ?? 'invalid'}`);
    copyTree(src, join(stage, 'providers', name));
    names.push(name);
  }
  return names;
}

function stageMeta(dir: string, rel: string, appRoot: string, stage: string): void {
  const metaSrc = join(appRoot, 'providers', 'meta');
  const overlay = inside(dir, rel, 'dir');
  const code = codePaths(metaSrc);
  const files = walk(overlay);
  if (files.length === 0) fail(`${rel} is empty`);
  for (const f of files) if (!overlayAllowed(f, code)) fail(`${rel}/${f}: an overlay may only replace the template's code paths (MANIFEST.code), not ${f}`);
  const to = join(stage, 'meta');
  copyTree(metaSrc, to);
  for (const f of files) {
    mkdirSync(join(to, 'template', f, '..'), { recursive: true });
    copyFileSync(join(overlay, f), join(to, 'template', f));
  }
}

/** The resolved values (pure): the file's fields over the app's own. */
export function resolveDistribution(f: DistributionFile, providers: string[]): ResolvedDistribution {
  const d = DEFAULT_DISTRIBUTION;
  return ResolvedDistributionSchema.parse({
    name: f.name,
    title: f.title ?? d.title,
    appId: f.appId ?? `local.${f.name}`,
    description: f.description ?? d.description,
    about: f.about ?? '',
    helpUrl: f.helpUrl ?? '',
    settings: f.settings ?? {},
    providers,
    metaStaged: !!f.meta,
  });
}

/** Validates the distribution folder and stages it into `stage` (default `<appRoot>/out/distribution/`). */
export function stageDistribution(dir: string, appRoot: string, stage = join(appRoot, STAGE_REL)): ResolvedDistribution {
  const f = readDistributionFile(dir);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  try {
    if (f.icon) stageIcon(dir, f.icon, stage);
    const providers = stageProviders(dir, f.providers ?? [], stage);
    if (f.meta) stageMeta(dir, f.meta.overlay, appRoot, stage);
    const resolved = resolveDistribution(f, providers);
    writeFileSync(join(stage, 'resolved.json'), JSON.stringify({ ...resolved, icon: !!f.icon }, null, 2) + '\n');
    return resolved;
  } catch (err) {
    rmSync(stage, { recursive: true, force: true });
    throw err;
  }
}

/**
 * For the build config: the distribution named by `ANUBIS_DISTRIBUTION` (an absolute path, or relative to `cwd`),
 * staged; null when the variable is unset or empty, after removing an earlier build's staged folder.
 */
export function prepareDistribution(env: NodeJS.ProcessEnv, appRoot: string, cwd = process.cwd()): ResolvedDistribution | null {
  const v = env[ENV_VAR]?.trim();
  if (!v) {
    rmSync(join(appRoot, STAGE_REL), { recursive: true, force: true });
    return null;
  }
  const dir = isAbsolute(v) ? v : resolve(cwd, v);
  return stageDistribution(dir, appRoot);
}
