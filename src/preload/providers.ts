import { ipcRenderer } from 'electron';
import type { ProvidersApi } from '../shared/providersApi';
import type { PlannerState, ProviderInfo } from '../shared/provider';
import { on } from './on';

export const providersApi: ProvidersApi = {
  list: () => ipcRenderer.invoke('providers:list'),
  preview: (dir) => ipcRenderer.invoke('providers:preview', dir),
  trust: (dir, fingerprint) => ipcRenderer.invoke('providers:trust', dir, fingerprint),
  remove: (id) => ipcRenderer.invoke('providers:remove', id),
  setActive: (id) => ipcRenderer.invoke('providers:setActive', id),
  setAutoSubmit: (id, on) => ipcRenderer.invoke('providers:setAutoSubmit', id, on),
  action: (input) => ipcRenderer.invoke('providers:action', input),
  plannerSpec: () => ipcRenderer.invoke('providers:plannerSpec'),
  launchPlanner: (winId) => ipcRenderer.invoke('providers:launchPlanner', winId),
  launchFile: (winId, file) => ipcRenderer.invoke('providers:launchFile', winId, file),
  metaInstall: (input) => ipcRenderer.invoke('providers:metaInstall', input),
  metaPlan: (dir) => ipcRenderer.invoke('providers:metaPlan', dir),
  metaUpgrade: (dir, fingerprint) => ipcRenderer.invoke('providers:metaUpgrade', dir, fingerprint),
  onChanged: (cb) => on<ProviderInfo[]>('providers:changed', cb),
  onPlanner: (cb) => on<PlannerState>('providers:planner', cb),
};
