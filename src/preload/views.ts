import { ipcRenderer } from 'electron';
import type { ViewsApi } from '../shared/viewsApi';

/** `window.anubis.views` (the Projects and Jira views): named, typed functions only. */
export const viewsApi: ViewsApi = {
  metaCommand: (line) => ipcRenderer.invoke('views:metaCommand', line),
};
