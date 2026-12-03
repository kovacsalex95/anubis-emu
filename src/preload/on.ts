import { ipcRenderer } from 'electron';

/** Subscribes to a main → page push channel; returns the unsubscribe function. Shared by every preload file. */
export function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
