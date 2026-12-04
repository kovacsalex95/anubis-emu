import { accessSync, chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, watch, writeSync, type Dirent, type FSWatcher, type Stats } from 'node:fs';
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
  /** Throws like readFileSync. */
  readBytes(p: string): Buffer {
    return readFileSync(hp(p));
  },
  /** The file's text, or null when it does not exist. Other errors throw. */
  readTextOrNull(p: string): string | null {
    try {
      return readFileSync(hp(p), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  },
  /** At most `max` bytes from the start (or the end) of a file, as text; '' when it cannot be read. */
  readPart(p: string, max: number, fromEnd = false): string {
    let fd: number | null = null;
    try {
      const file = hp(p);
      const size = statSync(file).size;
      const len = Math.min(size, max);
      const buf = Buffer.alloc(len);
      fd = openSync(file, 'r');
      readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
      return buf.toString('utf8');
    } catch {
      return '';
    } finally {
      if (fd !== null) closeSync(fd);
    }
  },
  /** Creates the folder and its parents. Throws on failure. */
  mkdirp(p: string, mode = 0o700): void {
    mkdirSync(hp(p), { recursive: true, mode });
  },
  /**
   * Writes `data` atomically (a temp file beside it, fsync, rename). Throws on failure. `mode` is best effort: a
   * Windows path into WSL keeps the distro's default.
   */
  writeAtomic(p: string, data: string, mode = 0o600): void {
    const target = hp(p);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, 'w', mode);
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(tmp, target);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        // already gone
      }
      throw err;
    }
    hfs.chmod(p, mode);
  },
  /** Copies a file the app itself holds (`hostSrc`, a path on this machine) to a shell path. Throws on failure. */
  copyIn(hostSrc: string, p: string): void {
    copyFileSync(hostSrc, hp(p));
  },
  /** Copies a file between two shell paths. Throws on failure. */
  copy(from: string, to: string): void {
    copyFileSync(hp(from), hp(to));
  },
  /** Removes a file (or a link); a missing one is fine. */
  rm(p: string): void {
    rmSync(hp(p), { force: true });
  },
  /** Removes an empty folder. Throws on failure. */
  rmdir(p: string): void {
    rmdirSync(hp(p));
  },
  /** Best effort (a Windows path into WSL may not take a mode). */
  chmod(p: string, mode: number): void {
    try {
      chmodSync(hp(p), mode);
    } catch {
      // keep the default mode
    }
  },
  async statAsync(p: string): Promise<Stats> {
    return stat(hp(p));
  },
  async openAsync(p: string) {
    return open(hp(p), 'r');
  },
};
