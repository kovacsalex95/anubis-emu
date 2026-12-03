import type { makeHandle } from './ipc';
import type { Store } from './store';
import type { PtyManager } from './pty';
import type { MetaBridge } from './meta/bridge';
import type { Launcher } from './launch/launcher';
import type { StatusEngine } from './status/engine';

/**
 * What main hands to the Sessions and views IPC registration (`sessions/ipc.ts`, `views/ipc.ts`), so neither edits
 * `main/index.ts`. Every handler still goes through `handle` (sender check + zod tuple).
 */
export type ExtIpcDeps = {
  handle: ReturnType<typeof makeHandle>;
  store: Store;
  ptys: PtyManager;
  meta: MetaBridge;
  launcher: Launcher;
  status: StatusEngine;
  /** A main → page push (the page subscribes in the matching preload file). */
  send(channel: string, payload: unknown): void;
};
