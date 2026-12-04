import { ipcRenderer } from 'electron';
import type { ReadyJob } from '../shared/sessions';
import type { SessionsApi } from '../shared/sessionsApi';
import { on } from './on';

/** `window.anubis.sessions` (the Sessions tree): named, typed functions only. */
export const sessionsApi: SessionsApi = {
  jobs: () => ipcRenderer.invoke('sessions:jobs'),
  onJobs: (cb) => on<ReadyJob[]>('sessions:jobs', cb),
  rescan: () => ipcRenderer.invoke('sessions:rescan'),
  launchJob: (winId, file) => ipcRenderer.invoke('sessions:launchJob', winId, file),
  dismissJob: (file) => ipcRenderer.invoke('sessions:dismissJob', file),
};
