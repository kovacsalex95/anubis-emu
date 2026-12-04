import { ipcRenderer } from 'electron';
import type { IntegrationsApi } from '../shared/integrationsApi';

export const integrationsApi: IntegrationsApi = {
  hookStatus: () => ipcRenderer.invoke('hook:status'),
  hookPreview: (kind) => ipcRenderer.invoke('hook:preview', kind),
  hookApply: (kind, baseHash) => ipcRenderer.invoke('hook:apply', kind, baseHash),
};
