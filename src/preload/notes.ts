import { ipcRenderer } from 'electron';
import type { NotesApi } from '../shared/notesApi';

/** `window.anubis.notes`: named, typed functions only. */
export const notesApi: NotesApi = {
  list: (ws) => ipcRenderer.invoke('notes:list', ws),
  read: (ws, name) => ipcRenderer.invoke('notes:read', ws, name),
  write: (ws, name, text) => ipcRenderer.invoke('notes:write', ws, name, text),
  create: (ws) => ipcRenderer.invoke('notes:create', ws),
  rename: (ws, from, to) => ipcRenderer.invoke('notes:rename', ws, from, to),
  move: (from, name, to) => ipcRenderer.invoke('notes:move', from, name, to),
  copy: (from, name, to) => ipcRenderer.invoke('notes:copy', from, name, to),
  delete: (ws, name) => ipcRenderer.invoke('notes:delete', ws, name),
  setOpen: (ws, name) => ipcRenderer.invoke('notes:setOpen', ws, name),
  export: (ws, name) => ipcRenderer.invoke('notes:export', ws, name),
};
