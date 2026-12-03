import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { LaunchSpec } from '../../shared/launch';
import type { Win } from '../../shared/state';
import { log, errText } from '../log';
import { childrenOf, processTable } from '../proc';
import type { PtyManager } from '../pty';
import type { Store } from '../store';
import { buildCommand } from './command';
import { validateSpec } from './validate';

export type LaunchResult = { ok: true; sessionId: string } | { ok: false; error: string };

const CTRL_U = '\x15';
const ENTER_DELAY_MS = 300;

type Deps = {
  ptys: PtyManager;
  store: Store;
  /** Tells the page which windows main changed. */
  pushWindows: (wins: Win[]) => void;
  /** Called after a launch line was typed (status engine: `starting`). */
  onTyped?: (winId: string, sessionId: string) => void;
  hasChildren?: (pid: number) => boolean;
};

function defaultHasChildren(pid: number): boolean {
  return childrenOf(pid, processTable()).length > 0;
}

function sameDir(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** Validates a LaunchSpec and types the command line, visibly, into the window's shell. */
export class Launcher {
  private readonly busy = new Set<string>();

  constructor(private readonly deps: Deps) {}

  async launch(winId: string, raw: unknown): Promise<LaunchResult> {
    const { store, ptys } = this.deps;
    const settings = store.get().settings;
    const v = validateSpec(raw, settings.devRoot);
    if (!v.ok) return v;
    const spec = v.spec;
    const win = store.get().windows.find((w) => w.id === winId);
    if (!win) return { ok: false, error: 'unknown window' };
    if (!sameDir(win.cwd, spec.cwd)) return { ok: false, error: 'this window is in another directory; open a new one' };
    if (this.busy.has(winId)) return { ok: false, error: 'a launch is already being typed in this window' };

    this.busy.add(winId);
    try {
      if (!(await ptys.waitOpen(winId, 10_000))) return { ok: false, error: 'the window has no shell' };
      await ptys.whenReady(winId, 1500);
      const pid = ptys.pid(winId);
      const hasChildren = this.deps.hasChildren ?? defaultHasChildren;
      if (pid === undefined || hasChildren(pid)) return { ok: false, error: 'this window is busy, open a new one' };

      const sessionId = spec.resume ?? randomUUID();
      let line: string;
      try {
        line = buildCommand(spec, sessionId);
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
      ptys.input(winId, CTRL_U + line);
      if (settings.autoEnter) {
        setTimeout(() => {
          if (ptys.has(winId)) ptys.input(winId, '\r');
        }, ENTER_DELAY_MS);
      }

      const { resume: _r, ...lastLaunch } = spec;
      const keepLaunch: LaunchSpec = spec.resume && win.claude ? win.claude.lastLaunch : lastLaunch;
      const next = store.update((s) => ({
        ...s,
        windows: s.windows.map((w) =>
          w.id !== winId
            ? w
            : {
                ...w,
                kind: 'claude' as const,
                title: spec.name,
                claude: { sessionId, name: spec.name, lastLaunch: keepLaunch, startedAt: new Date().toISOString(), seen: false, ...(spec.resume && win.claude?.talked ? { talked: true } : {}) },
              },
        ),
      }));
      this.deps.pushWindows(next.windows.filter((w) => w.id === winId));
      this.deps.onTyped?.(winId, sessionId);
      log('info', 'launch typed', { winId, resume: !!spec.resume, autoEnter: settings.autoEnter });
      return { ok: true, sessionId };
    } finally {
      this.busy.delete(winId);
    }
  }
}
