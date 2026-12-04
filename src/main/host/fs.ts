import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, statSync, watch, type Dirent, type FSWatcher, type Stats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { host } from './index';

/**
 * File access by shell path (see Host). Each call maps the path with the current Host first; on Linux and macOS that
 * is the same path. Functions return null instead of throwing for a missing path.
 */
const hp = (p: string) => host().toHostPath(p);

export const hfs = {
  real(p: string): string | null {
    return host().realpath(p);
  },
  exists(p: string): boolean {
    return existsSync(hp(p));
  },
  stat(p: string): Stats | null {
    try {
      return statSync(hp(p));
    } catch {
      return null;
    }
  },
  lstat(p: string): Stats | null {
    try {
      return lstatSync(hp(p));
    } catch {
      return null;
    }
  },
  isDir(p: string): boolean {
    return !!hfs.stat(p)?.isDirectory();
  },
  readable(p: string): boolean {
    try {
      accessSync(hp(p), constants.R_OK);
      return true;
    } catch {
      return false;
    }
  },
  /** Throws like readFileSync (callers turn errors into their own messages). */
  readText(p: string): string {
    return readFileSync(hp(p), 'utf8');
  },
  /** Throws like readdirSync. */
  list(p: string): string[] {
    return readdirSync(hp(p));
  },
  /** Throws like readdirSync. */
  entries(p: string): Dirent[] {
    return readdirSync(hp(p), { withFileTypes: true });
  },
  /** null when the Host has no change notifications, or the folder is gone. */
  watch(p: string, onChange: () => void): FSWatcher | null {
    if (!host().supportsWatch) return null;
    try {
      return watch(hp(p), { persistent: false }, onChange);
    } catch {
      return null;
    }
  },
  async statAsync(p: string): Promise<Stats> {
    return stat(hp(p));
  },
  async openAsync(p: string) {
    return open(hp(p), 'r');
  },
};
