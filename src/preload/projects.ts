import { ipcRenderer } from 'electron';
import type { ProjectsApi } from '../shared/projectsApi';
import type { BuiltinProject } from '../shared/projects';
import { on } from './on';

export const projectsApi: ProjectsApi = {
  list: () => ipcRenderer.invoke('projects:list'),
  save: (input, originalKey) => ipcRenderer.invoke('projects:save', input, originalKey),
  addMany: (inputs) => ipcRenderer.invoke('projects:addMany', inputs),
  setStatus: (key, status) => ipcRenderer.invoke('projects:setStatus', key, status),
  remove: (key) => ipcRenderer.invoke('projects:remove', key),
  importCandidates: (jira) => ipcRenderer.invoke('projects:importCandidates', jira),
  onChanged: (cb) => on<BuiltinProject[]>('projects:changed', cb),
};
