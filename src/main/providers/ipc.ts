import { app } from 'electron';
import { join } from 'node:path';
import { z } from 'zod';
import { IdSchema } from '../../shared/ids';
import { DIST, stagedDir } from '../distribution';
import { posixAbsPath } from '../../shared/paths';
import { ActionInputSchema, InstallInputSchema } from '../../shared/provider';
import type { makeHandle } from '../ipc';
import type { ProviderHost } from './host';

/**
 * The META template shipped with the app (`providers/meta`, beside the asar when packaged). A path on this machine.
 * Unpackaged with a distribution that lays an overlay over it: the staged copy in out/distribution/meta.
 */
export function metaSource(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'providers', 'meta');
  if (DIST.metaStaged) return join(stagedDir(false, '', __dirname), 'meta');
  return join(__dirname, '..', '..', 'providers', 'meta'); // out/main → the repo root
}

/** The distribution's bundled provider folders, on this machine (none without a distribution). */
export function bundledProviderDirs(): string[] {
  const base = app.isPackaged ? join(process.resourcesPath, 'distribution', 'providers') : join(stagedDir(false, '', __dirname), 'providers');
  return DIST.providers.map((n) => join(base, n));
}

const Dir = posixAbsPath();
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

/** The provider host's IPC. Inputs are parsed here; trust is checked again in the host before every run. */
export function registerProvidersIpc(handle: ReturnType<typeof makeHandle>, host: ProviderHost, onChange: () => void): void {
  handle('providers:list', [], () => host.list());
  handle('providers:preview', [Dir], (dir) => host.preview(dir));
  handle('providers:trust', [Dir, z.string().regex(/^[0-9a-f]{64}$/)], (dir, fp) => {
    const r = host.trust(dir, fp);
    onChange();
    return r;
  });
  handle('providers:remove', [Id], (id) => {
    const r = host.remove(id);
    onChange();
    return r;
  });
  handle('providers:setActive', [z.union([z.literal(''), Id])], (id) => {
    const r = host.setActive(id);
    onChange();
    return r;
  });
  handle('providers:setAutoSubmit', [Id, z.boolean()], (id, on) => host.setAutoSubmit(id, on));
  handle('providers:action', [ActionInputSchema], (input) => host.action(input));
  handle('providers:plannerSpec', [], () => host.plannerSpec());
  handle('providers:launchPlanner', [IdSchema], (winId) => host.launchPlanner(winId));
  handle('providers:metaPlan', [Dir], (dir) => host.metaPlan(dir));
  handle('providers:metaUpgrade', [Dir, z.string().regex(/^[0-9a-f]{64}$/)], async (dir, fp) => {
    const r = await host.metaUpgrade(dir, fp);
    onChange();
    return r;
  });
  handle('providers:metaInstall', [InstallInputSchema], async (input) => {
    const r = await host.metaInstall(input);
    onChange();
    return r;
  });
  handle('providers:launchFile', [IdSchema, posixAbsPath(4096)], (winId, file) => host.launchFile(winId, file));
}
