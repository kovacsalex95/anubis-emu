import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { isWithin } from '../fsutil';
import { hfs } from '../host/fs';
import { MANIFEST_NAME, MAX_MANIFEST_BYTES, ManifestSchema, type Manifest, type ProviderEntry, type ProviderPreview } from '../../shared/provider';

/** A command file above this is not hashed (and the manifest is refused): providers are small scripts. */
const MAX_HASHED_FILE = 8 * 1024 * 1024;

/** Provider folders are shell paths (on Windows, inside WSL): every file access goes through the Host. */
const { isAbsolute, join } = posix;
const real = (p: string) => hfs.real(p);
const within = (child: string, root: string) => isWithin(child, root, { allowEqual: true });

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export type ReadManifest = { ok: true; dir: string; manifest: Manifest } | { ok: false; error: string };

/** Reads and parses `<dir>/anubis-provider.json` (a small regular file). `dir` comes back as its real path. */
export function readManifest(dir: string): ReadManifest {
  if (!isAbsolute(dir)) return { ok: false, error: 'the folder must be an absolute path' };
  const root = real(dir);
  if (!root || !hfs.isDir(root)) return { ok: false, error: 'the folder does not exist' };
  const file = join(root, MANIFEST_NAME);
  let raw: unknown;
  try {
    const st = hfs.lstat(file);
    if (!st?.isFile()) return { ok: false, error: `${MANIFEST_NAME} is not a regular file` };
    if (st.size > MAX_MANIFEST_BYTES) return { ok: false, error: `${MANIFEST_NAME} is too large` };
    raw = JSON.parse(hfs.readText(file));
  } catch {
    return { ok: false, error: `no readable ${MANIFEST_NAME} in this folder` };
  }
  const p = ManifestSchema.safeParse(raw);
  if (!p.success) {
    const i = p.error.issues[0];
    return { ok: false, error: `${MANIFEST_NAME}: ${i ? `${i.path.join('.') || 'file'} ${i.message}` : 'invalid'}` };
  }
  if (p.data.planner) {
    const cwd = real(join(root, p.data.planner.cwd));
    if (!cwd || !within(cwd, root)) return { ok: false, error: `${MANIFEST_NAME}: planner.cwd is not a folder inside the provider` };
  }
  return { ok: true, dir: root, manifest: p.data };
}

/**
 * the files a manifest's commands name. Every relative argv entry that is an existing regular file inside
 * the folder (after symlinks) counts, so `["python3", "scripts/provider.py", "snapshot"]` names `scripts/provider.py`.
 * A relative entry that resolves outside the folder is an error.
 */
export function commandFiles(root: string, m: Manifest): { ok: true; files: string[] } | { ok: false; error: string } {
  const out = new Set<string>();
  for (const argv of [m.commands.snapshot, m.commands.action]) {
    for (const a of argv) {
      if (isAbsolute(a) || a.startsWith('-')) continue;
      const rp = real(join(root, a));
      if (!rp) continue;
      if (!within(rp, root)) return { ok: false, error: `the command file ${a} is outside the provider folder` };
      if (hfs.stat(rp)?.isFile()) out.add(a.replace(/^\.\//, ''));
    }
  }
  return { ok: true, files: [...out].sort() };
}

/** SHA-256 of the manifest and each command file; a file that cannot be read gets no hash (it counts as changed). */
export function hashFiles(root: string, files: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of [MANIFEST_NAME, ...files]) {
    try {
      const p = join(root, f);
      const st = hfs.stat(p);
      if (!st?.isFile() || st.size > MAX_HASHED_FILE) continue;
      out[f] = sha256(hfs.readBytes(p));
    } catch {
      // unreadable: no hash
    }
  }
  return out;
}

export function fingerprintOf(hashes: Record<string, string>): string {
  return sha256(
    Object.keys(hashes)
      .sort()
      .map((k) => `${k}\0${hashes[k]}`)
      .join('\n'),
  );
}

/** The files whose hash differs (added, removed or changed) between what was trusted and now. */
export function changedFiles(trusted: Record<string, string>, now: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(trusted), ...Object.keys(now)]);
  return [...keys].filter((k) => trusted[k] !== now[k]).sort();
}

export type Current = { ok: true; dir: string; manifest: Manifest; hashes: Record<string, string> } | { ok: false; error: string };

/** The provider as it is on disk now: manifest, command files and their hashes. */
export function current(dir: string): Current {
  const m = readManifest(dir);
  if (!m.ok) return m;
  const files = commandFiles(m.dir, m.manifest);
  if (!files.ok) return files;
  return { ok: true, dir: m.dir, manifest: m.manifest, hashes: hashFiles(m.dir, files.files) };
}

/** What "Add provider…" shows before anything runs. `known`: the stored entry for this folder, if any. */
export function preview(dir: string, known: ProviderEntry | undefined): ProviderPreview {
  const c = current(dir);
  if (!c.ok) return c;
  const m = c.manifest;
  return {
    ok: true,
    dir: c.dir,
    name: m.name,
    description: m.description,
    commands: { snapshot: [...m.commands.snapshot], action: [...m.commands.action] },
    planner: m.planner ? { sessionName: m.planner.sessionName, cwd: m.planner.cwd, typePatterns: [...m.planner.typePatterns] } : null,
    capabilities: m.capabilities,
    files: Object.keys(c.hashes)
      .sort()
      .map((path) => ({ path, sha256: c.hashes[path]! })),
    fingerprint: fingerprintOf(c.hashes),
    changed: known ? changedFiles(known.hashes, c.hashes) : null,
  };
}

export type Checked =
  | { state: 'ok'; dir: string; manifest: Manifest }
  | { state: 'paused'; changed: string[]; manifest: Manifest | null }
  | { state: 'missing'; error: string };

/** Before every run: the provider is paused when any trusted hash changed ("changed since you trusted it"). */
export function check(entry: ProviderEntry): Checked {
  const c = current(entry.dir);
  if (!c.ok) return { state: 'missing', error: c.error };
  const changed = changedFiles(entry.hashes, c.hashes);
  if (changed.length > 0 || c.dir !== entry.dir) return { state: 'paused', changed: changed.length ? changed : [MANIFEST_NAME], manifest: c.manifest };
  return { state: 'ok', dir: c.dir, manifest: c.manifest };
}
