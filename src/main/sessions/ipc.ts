import { IdSchema } from '../../shared/ids';
import { posixAbsPath } from '../../shared/paths';
import type { Services } from '../app/services';
import type { Handle } from '../ipc/core';

const FileSchema = posixAbsPath(4096);

/** The Sessions tree's ready jobs (its placeholder rows): `sessions:jobs` (get and push), rescan, launch, dismiss. */
export function registerSessionsIpc(handle: Handle, s: Pick<Services, 'readyJobs'>): void {
  const jobs = s.readyJobs;
  handle('sessions:jobs', [], () => jobs.list());
  handle('sessions:rescan', [], () => jobs.rescan());
  handle('sessions:launchJob', [IdSchema, FileSchema], (winId, file) => jobs.launch(winId, file));
  handle('sessions:dismissJob', [FileSchema], (file) => jobs.dismiss(file));
}
