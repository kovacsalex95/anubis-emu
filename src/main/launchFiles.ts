import { hfs } from './host/fs';
import type { LaunchSpec } from '../shared/launch';
import type { Store } from './store';

/**
 * Parsed-and-validated launch files, so a poll does not re-read, re-parse and re-validate every file every few
 * seconds. An entry is reused while the file's mtime and size, and `sig` (the settings its validation depends on),
 * are unchanged, for at most `ttlMs`: validation also looks at other files (the cwd, the prompt), which can change
 * without touching the launch file.
 */
export class ParseCache<T> {
  private readonly entries = new Map<string, { mtimeMs: number; size: number; sig: string; at: number; value: T }>();

  constructor(
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get(file: string, sig: string, read: () => T): T {
    const st = hfs.stat(file);
    if (!st) {
      this.entries.delete(file);
      return read();
    }
    const hit = this.entries.get(file);
    const now = this.now();
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.sig === sig && now - hit.at < this.ttlMs) return hit.value;
    const value = read();
    this.entries.set(file, { mtimeMs: st.mtimeMs, size: st.size, sig, at: now, value });
    return value;
  }

  /** Forgets files that are no longer listed. */
  keepOnly(files: Iterable<string>): void {
    const keep = new Set(files);
    for (const f of this.entries.keys()) if (!keep.has(f)) this.entries.delete(f);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** How many handled launch files are remembered (oldest dropped first). */
export const MAX_HANDLED = 5000;

/** The launch spec of a launch file (a META card or a worker job): never a resume, never a command. */
export function specOf(c: { cwd: string; name: string; promptPath: string | null; worktree: string | null; permissionMode: string }): LaunchSpec {
  return {
    cwd: c.cwd,
    name: c.name,
    ...(c.promptPath ? { promptPath: c.promptPath } : {}),
    ...(c.worktree ? { worktree: c.worktree } : {}),
    permissionMode: c.permissionMode as LaunchSpec['permissionMode'],
  };
}

/** Marks a launch file as launched or dismissed: it is not offered again. */
export function markHandled(store: Store, file: string): void {
  store.update((s) => ({
    ...s,
    handledLaunchFiles: [...s.handledLaunchFiles.filter((f) => f !== file), file].slice(-MAX_HANDLED),
  }));
}
