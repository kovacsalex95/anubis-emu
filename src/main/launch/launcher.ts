import { randomUUID } from 'node:crypto';
import { hfs } from '../host/fs';
import type { LaunchSpec } from '../../shared/launch';
import type { Win } from '../../shared/state';
import { log, errText } from '../log';
import type { PtyManager } from '../pty';
import type { Store } from '../store';
import { buildCommand } from './command';
import { CLEAR_LINE } from './quote';
import { validateSpec } from './validate';
import { titleAfterLaunch } from '../../shared/autoName';

export type LaunchResult = { ok: true; sessionId: string } | { ok: false; error: string };

const ENTER_DELAY_MS = 300;

type Deps = {
  ptys: PtyManager;
  store: Store;
  /** Tells the page which windows main changed. */
  pushWindows: (wins: Win[]) => void;
  /** Called after a launch line was typed (status engine: `starting`). */
  onTyped?: (winId: string, sessionId: string) => void;
  /** True when the window's shell is at its prompt (tests replace it). */
  isShellIdle?: (winId: string) => Promise<boolean>;
};

function sameDir(a: string, b: string): boolean {
  const ra = hfs.real(a);
  return ra !== null && ra === hfs.real(b);
}

/** Validates a LaunchSpec and types the command line, visibly, into the window's shell. */
export class Launcher {
  private readonly busy = new Set<string>();

  constructor(private readonly deps: Deps) {}

  /**
   * `opts` is main's only (never from the page): `extraRoots` lets a trusted provider's planner start in its own
   * folder, `submit` presses Enter whatever `autoEnter` says (the planner launch is submitted).
   */
  async launch(winId: string, raw: unknown, opts: { extraRoots?: readonly string[]; submit?: boolean } = {}): Promise<LaunchResult> {
    const { store, ptys } = this.deps;
    const settings = store.get().settings;
    const v = validateSpec(raw, [...settings.workspaceRoots, ...(opts.extraRoots ?? [])]);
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
      const idle = this.deps.isShellIdle ?? ((id: string) => ptys.isIdle(id));
      if (!(await idle(winId))) return { ok: false, error: 'this window is busy, open a new one' };
      const family = ptys.family(winId);
      if (!family) return { ok: false, error: 'launch lines need bash, zsh or fish (set $SHELL to one of them)' };

      const sessionId = spec.resume ?? randomUUID();
      let line: string;
      try {
        line = buildCommand(spec, sessionId, family);
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
      ptys.input(winId, CLEAR_LINE + line);
      const submit = settings.autoEnter || opts.submit === true;
      if (submit) {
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
                title: titleAfterLaunch(w, spec.name),
                claude: { sessionId, name: spec.name, lastLaunch: keepLaunch, startedAt: new Date().toISOString(), seen: false, ...(spec.resume && win.claude?.talked ? { talked: true } : {}) },
              },
        ),
      }));
      this.deps.pushWindows(next.windows.filter((w) => w.id === winId));
      this.deps.onTyped?.(winId, sessionId);
      log('info', 'launch typed', { winId, resume: !!spec.resume, autoEnter: submit });
      return { ok: true, sessionId };
    } finally {
      this.busy.delete(winId);
    }
  }
}
