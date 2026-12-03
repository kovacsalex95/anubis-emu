import { z } from 'zod';
import { IdSchema } from '../../shared/ids';
import type { ExtIpcDeps } from '../extIpc';
import { ReadyJobs } from './readyJobs';

const FileSchema = z.string().startsWith('/').max(4096);

/** The ready jobs (ghost nodes of the Sessions tree): `sessions:jobs` (get and push), launch, dismiss. */
export function registerSessionsIpc(deps: ExtIpcDeps): ReadyJobs {
  const jobs = new ReadyJobs({
    store: deps.store,
    snapshot: () => deps.meta.snapshot(false),
    metaCards: () => deps.meta.cards(),
    metaLaunch: (winId, file) => deps.meta.launchCard(winId, file),
    metaDismiss: (file) => deps.meta.dismissCard(file),
    launch: (winId, spec) => deps.launcher.launch(winId, spec),
    push: (list) => deps.send('sessions:jobs', list),
  });
  deps.handle('sessions:jobs', [], () => jobs.list());
  deps.handle('sessions:rescan', [], () => jobs.rescan());
  deps.handle('sessions:launchJob', [IdSchema, FileSchema], (winId, file) => jobs.launch(winId, file));
  deps.handle('sessions:dismissJob', [FileSchema], (file) => jobs.dismiss(file));
  jobs.start();
  return jobs;
}
