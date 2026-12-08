/// <reference lib="dom" />
import { contextBridge, ipcRenderer } from 'electron';
import type { AnubisApi, PtyEvent } from '../shared/api';
import type { Settings, Win } from '../shared/state';
import type { StatusMap } from '../shared/status';
import type { LaunchCard } from '../shared/meta';
import { toPlatform } from '../shared/shortcuts';
import { on } from './on';
import { sessionsApi } from './sessions';
import { viewsApi } from './views';
import { integrationsApi } from './integrations';
import { projectsApi } from './projects';
import { providersApi } from './providers';
import { notesApi } from './notes';

// Output ports stay in the preload: the page only gets a callback per window.
const ports = new Map<string, MessagePort>();
const listeners = new Map<string, (ev: PtyEvent) => void>();
const backlog = new Map<string, PtyEvent[]>();

function deliver(winId: string, ev: PtyEvent): void {
  const cb = listeners.get(winId);
  if (cb) cb(ev);
  else backlog.set(winId, [...(backlog.get(winId) ?? []), ev]);
  if (ev.t === 'x') {
    ports.get(winId)?.close();
    ports.delete(winId);
  }
}

ipcRenderer.on('pty:port', (event, winId: unknown) => {
  const port = event.ports[0];
  if (typeof winId !== 'string' || !port) return;
  ports.get(winId)?.close();
  ports.set(winId, port);
  port.onmessage = (msg: MessageEvent<PtyEvent>) => deliver(winId, msg.data);
  port.start();
});


const api: AnubisApi = {
  pty: {
    open: (winId, cols, rows) => ipcRenderer.invoke('pty:open', winId, cols, rows),
    input: (winId, data) => ipcRenderer.invoke('pty:input', winId, data),
    resize: (winId, cols, rows) => ipcRenderer.invoke('pty:resize', winId, cols, rows),
    close: (winId) => ipcRenderer.invoke('pty:close', winId),
    onEvent: (winId, cb) => {
      listeners.set(winId, cb);
      const queued = backlog.get(winId);
      backlog.delete(winId);
      queued?.forEach(cb);
      return () => {
        if (listeners.get(winId) === cb) listeners.delete(winId);
      };
    },
  },
  state: {
    get: () => ipcRenderer.invoke('state:get'),
    save: (layout) => ipcRenderer.invoke('state:save', layout),
    onWindows: (cb) => on<Win[]>('state:windows', cb),
  },
  windows: {
    create: (req) => ipcRenderer.invoke('windows:create', req),
    close: (winId) => ipcRenderer.invoke('windows:close', winId),
    liveCwd: (winId) => ipcRenderer.invoke('windows:liveCwd', winId),
    liveFolders: (winIds) => ipcRenderer.invoke('windows:liveFolders', winIds),
    branch: (winId) => ipcRenderer.invoke('windows:branch', winId),
  },
  workspaces: {
    checkDir: (path) => ipcRenderer.invoke('workspaces:checkDir', path),
    setItems: (workspaceId, items) => ipcRenderer.invoke('workspaces:setItems', workspaceId, items),
    missingDirs: (workspaceId) => ipcRenderer.invoke('workspaces:missingDirs', workspaceId),
  },
  launch: (winId, spec) => ipcRenderer.invoke('launch', winId, spec),
  repos: { list: () => ipcRenderer.invoke('repos:list') },
  status: {
    get: () => ipcRenderer.invoke('status:get'),
    onUpdate: (cb) => on<StatusMap>('status:update', cb),
    onReveal: (cb) => on<string>('window:reveal', cb),
  },
  dialog: {
    pickPromptFile: () => ipcRenderer.invoke('dialog:pickPromptFile'),
    pickFolder: (start) => ipcRenderer.invoke('dialog:pickFolder', start ?? null),
  },
  meta: {
    snapshot: (force) => ipcRenderer.invoke('meta:snapshot', force),
    cards: () => ipcRenderer.invoke('meta:cards'),
    onCards: (cb) => on<LaunchCard[]>('meta:cards', cb),
    launchCard: (winId, file) => ipcRenderer.invoke('meta:launchCard', winId, file),
    dismissCard: (file) => ipcRenderer.invoke('meta:dismissCard', file),
    start: (key, label) => ipcRenderer.invoke('meta:start', key, label ?? null),
  },
  jira: {
    status: () => ipcRenderer.invoke('jira:status'),
    setSettings: (patch) => ipcRenderer.invoke('jira:setSettings', patch),
    setToken: (token) => ipcRenderer.invoke('jira:setToken', token),
    clearToken: () => ipcRenderer.invoke('jira:clearToken'),
    test: () => ipcRenderer.invoke('jira:test'),
    discoverCloudId: (site) => ipcRenderer.invoke('jira:discoverCloudId', site),
    mySprint: (force) => ipcRenderer.invoke('jira:mySprint', force),
    issue: (key) => ipcRenderer.invoke('jira:issue', key),
    search: (text) => ipcRenderer.invoke('jira:search', text),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    checkFolders: (f) => ipcRenderer.invoke('settings:checkFolders', f),
    onChanged: (cb) => on<Settings>('settings:changed', cb),
  },
  clipboard: {
    read: () => ipcRenderer.invoke('clipboard:read'),
    write: (text) => ipcRenderer.invoke('clipboard:write', text),
  },
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  app: { info: () => ipcRenderer.invoke('app:info'), platform: toPlatform(process.platform), quit: () => ipcRenderer.invoke('app:quit') },
  appWindow: {
    chrome: () => ipcRenderer.invoke('window:chrome'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    onMaximized: (cb) => on<boolean>('window:maximized', cb),
  },
  sessions: sessionsApi,
  views: viewsApi,
  integrations: integrationsApi,
  projects: projectsApi,
  providers: providersApi,
  notes: notesApi,
};

contextBridge.exposeInMainWorld('anubis', api);
