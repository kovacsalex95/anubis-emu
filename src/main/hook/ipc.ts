import { app } from 'electron';
import { join } from 'node:path';
import { z } from 'zod';
import type { HookStatus } from '../../shared/integrationsApi';
import type { Host } from '../host';
import type { makeHandle } from '../ipc';
import { log, errText } from '../log';
import { applyChange, hookStatus, previewChange, HANDLER_NAME } from './install';

/** The handler shipped with the app (`resources/hooks`, beside the asar when packaged). A path on this machine. */
export function handlerSource(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources', 'hooks', HANDLER_NAME)
    : join(__dirname, '..', '..', 'resources', 'hooks', HANDLER_NAME); // out/main → the repo root
}

/** `python3 --version` where the shells (and Claude Code's hooks) run; null when it is missing. */
export async function pythonVersion(host: Host): Promise<string | null> {
  try {
    const out = await host.exec('python3', ['--version'], { timeoutMs: 10_000, maxBuffer: 64 * 1024 });
    return /Python (\S+)/.exec(out)?.[1] ?? 'unknown';
  } catch {
    return null;
  }
}

const Kind = z.enum(['install', 'remove', 'replace']);
/** `replace` is an install that also removes META's own `scripts/events.py` entries. */
const planOf = (k: z.infer<typeof Kind>) => ({ kind: k === 'remove' ? ('remove' as const) : ('install' as const), opts: { replaceMeta: k === 'replace' } });

/** Settings → Integrations: the app's Claude Code hook, in `~/.claude/settings.json` where Claude Code runs. */
export function registerHookIpc(handle: ReturnType<typeof makeHandle>, host: Host): void {
  handle('hook:status', [], async (): Promise<HookStatus> => ({ ...hookStatus(host.home, host.appDirs(), handlerSource()), python: await pythonVersion(host) }));
  handle('hook:preview', [Kind], (kind) => {
    const p = planOf(kind);
    const r = previewChange(host.home, host.appDirs(), p.kind, p.opts);
    return r.ok ? { ...r, kind } : r;
  });
  handle('hook:apply', [Kind, z.string().regex(/^[0-9a-f]{64}$/)], (kind, baseHash) => {
    try {
      const p = planOf(kind);
      const res = applyChange(host.home, host.appDirs(), p.kind, baseHash, handlerSource(), p.opts);
      log('info', `hook ${kind}`, { ok: res.ok, backup: res.ok ? !!res.backup : false });
      return res;
    } catch (err) {
      log('error', `hook ${kind} failed`, { err: errText(err).slice(0, 200) });
      return { ok: false, error: `could not ${kind} the hook (see the log)` };
    }
  });
}
