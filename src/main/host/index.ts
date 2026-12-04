import { PosixHost } from './posix';
import type { Host } from './types';
import { WslHost } from './wsl';

export type { AppDirs, Host, HostKind, ExecOptions } from './types';

/** The Host for this platform. Windows runs its shells in WSL (`distro`: a configured one, else the default). */
export function createHost(platform: NodeJS.Platform, opts: { distro?: string } = {}): Host {
  if (platform === 'win32') return new WslHost(opts.distro ? { distro: opts.distro } : {});
  return new PosixHost(platform === 'darwin' ? 'darwin' : 'linux');
}

/**
 * The Host in use. Main sets it once at start, before anything touches a shell path; until then (and in unit tests)
 * it is the Linux host, whose paths are the machine's.
 */
let current: Host = new PosixHost(process.platform === 'darwin' ? 'darwin' : 'linux');

export function setHost(h: Host): void {
  current = h;
}

export function host(): Host {
  return current;
}
