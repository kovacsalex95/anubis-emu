import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, safeStorage, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { IdSchema } from '../shared/ids';
import { LayoutSaveSchema, SettingsPatchSchema, type Win } from '../shared/state';
import { Launcher } from './launch/launcher';
import { MetaBridge } from './meta/bridge';
import { JiraService, type TokenCrypto } from './jira/service';
import { registerJiraIpc } from './jira/ipc';
import { KeySchema, type LaunchCard } from '../shared/meta';
import { listRepos } from './repos';
import { StatusEngine } from './status/engine';
import { findClaude } from './status/agents';
import type { StatusMap } from '../shared/status';
import { makeHandle, makeSenderCheck, IpcRefused } from './ipc';
import { initLog, log } from './log';
import { PtyManager } from './pty';
import { hardenSession, hardenWebContents, isSafeExternalUrl, secureWebPreferences } from './security';
import { mergeLayout, publicState } from './stateMerge';
import { Store } from './store';
import { registerSessionsIpc } from './sessions/ipc';
import { registerViewsIpc } from './views/ipc';

app.enableSandbox();
// Tests run the unpackaged app against a throwaway profile. A packaged build ignores this.
if (!app.isPackaged && process.env.ANUBIS_USER_DATA) {
  app.setPath('userData', process.env.ANUBIS_USER_DATA);
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const indexHtml = join(__dirname, '../renderer/index.html');
const indexUrl = pathToFileURL(indexHtml).href;
const MAX_LAYOUT_BYTES = 2 * 1024 * 1024;

/** The only page that may call IPC: our own index.html (or the dev server, unpackaged only). */
function isAppUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (devUrl) return url.origin === new URL(devUrl).origin;
    url.hash = '';
    url.search = '';
    return url.href === indexUrl;
  } catch {
    return false;
  }
}

let mainWindow: BrowserWindow | null = null;
let store: Store;
let quitting = false;
/** The user said yes to quitting (or nothing was running): `close` and `before-quit` let it through. */
let quitConfirmed = false;
let askingQuit = false;
const ptys = new PtyManager();

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** `claude --version`, once at start (no shell, 5 s). Read-only for the page; null when it fails. */
let claudeVersion: Promise<string | null> = Promise.resolve(null);
function readClaudeVersion(claudePath: string | null): Promise<string | null> {
  if (!claudePath) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(claudePath, ['--version'], { timeout: 5000, maxBuffer: 64 * 1024, shell: false }, (err, stdout) => {
      const v = /^\s*(\d+\.\d+[\w.-]*)/.exec(String(stdout ?? ''))?.[1] ?? null;
      if (err || !v) log('warn', 'claude --version failed');
      resolve(err ? null : v);
    });
  });
}

function pushWindows(wins: Win[]): void {
  mainWindow?.webContents.send('state:windows', wins);
}

let launcher: Launcher;
let meta: MetaBridge;
let jira: JiraService;

/** safeStorage. The backend is only known on Linux; elsewhere it is the OS keychain. */
const electronCrypto: TokenCrypto = {
  backend: () => (process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'os'),
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: async (plain) => {
    const buf = await safeStorage.encryptStringAsync(plain);
    // Chromium on Linux: `v10` = its built-in fallback key (no keyring), `v11` = a key from the keyring.
    if (process.platform === 'linux' && buf.subarray(0, 3).toString() !== 'v11') throw new Error('weak');
    return buf;
  },
  decrypt: async (cipher) => (await safeStorage.decryptStringAsync(cipher)).result,
};
let status: StatusEngine;

function pushStatuses(m: StatusMap): void {
  mainWindow?.webContents.send('status:update', m);
  meta?.onStatuses();
}

/** A desktop notification when a window needs the user and the app is not focused. */
function notifyNeedsYou(win: Win): void {
  if (!store.get().settings.notifications) return;
  if (mainWindow?.isFocused()) return;
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: win.title, body: 'needs you', silent: false });
  n.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('window:reveal', win.id);
  });
  n.show();
  log('info', 'needs-you notification', { winId: win.id });
}


function registerIpc(): void {
  const handle = makeHandle(ipcMain, makeSenderCheck(isAppUrl));
  const Cols = z.number().int().min(2).max(1000);
  const Rows = z.number().int().min(1).max(500);

  handle('pty:open', [IdSchema, Cols, Rows], (winId, cols, rows) => {
    const win = store.get().windows.find((w) => w.id === winId);
    if (!win || ptys.has(winId)) throw new IpcRefused('state');
    const dir = isDirectory(win.cwd) ? win.cwd : homedir();
    const port = ptys.open(winId, dir, cols, rows);
    mainWindow?.webContents.postMessage('pty:port', winId, [port]);
  });
  handle('pty:input', [IdSchema, z.string().max(64 * 1024)], (winId, data) => {
    if (!ptys.has(winId)) throw new IpcRefused('state');
    ptys.input(winId, data);
  });
  handle('pty:resize', [IdSchema, Cols, Rows], (winId, cols, rows) => {
    if (!ptys.has(winId)) throw new IpcRefused('state');
    ptys.resize(winId, cols, rows);
  });
  handle('pty:close', [IdSchema], (winId) => {
    ptys.close(winId);
  });

  handle('state:get', [], () => publicState(store.get(), homedir()));
  handle('status:get', [], () => status.current());
  handle('state:save', [z.unknown()], (raw) => {
    if (quitting) return;
    if (JSON.stringify(raw ?? null).length > MAX_LAYOUT_BYTES) throw new IpcRefused('arguments');
    const parsed = LayoutSaveSchema.safeParse(raw);
    if (!parsed.success) throw new IpcRefused('arguments');
    store.update((s) => mergeLayout(s, parsed.data));
  });

  handle('launch', [IdSchema, z.unknown()], (winId, spec) => launcher.launch(winId, spec));
  handle('repos:list', [], () => listRepos(store.get().settings.devRoot));
  handle('dialog:pickPromptFile', [], async () => {
    if (!mainWindow) return null;
    const metaProjects = join(store.get().settings.metaRoot, 'projects');
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Prompt file',
      defaultPath: isDirectory(metaProjects) ? metaProjects : homedir(),
      properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'Markdown and text', extensions: ['md', 'txt'] }, { name: 'All files', extensions: ['*'] }],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
  handle('settings:get', [], () => store.get().settings);
  handle('settings:set', [SettingsPatchSchema], (patch) => {
    const before = store.get().settings;
    const next = store.update((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
    if (before.metaRoot !== next.settings.metaRoot || before.devRoot !== next.settings.devRoot) meta.invalidate();
    return next.settings;
  });

  const FileSchema = z.string().startsWith('/').max(4096);
  handle('meta:snapshot', [z.boolean()], (force) => meta.snapshot(force));
  handle('meta:cards', [], () => meta.cards());
  handle('meta:launchCard', [IdSchema, FileSchema], (winId, file) => meta.launchCard(winId, file));
  handle('meta:dismissCard', [FileSchema], (file) => meta.dismissCard(file));
  handle('meta:start', [KeySchema], (key) => meta.startViaMeta(key));
  registerJiraIpc(handle, jira);

  handle('app:info', [], async () => ({ claudeVersion: await claudeVersion }));
  handle('clipboard:read', [], () => clipboard.readText());
  handle('clipboard:write', [z.string().max(4 * 1024 * 1024)], (text) => clipboard.writeText(text));
  handle('shell:openExternal', [z.string().max(4096)], async (url) => {
    if (!isSafeExternalUrl(url)) throw new IpcRefused('arguments');
    await shell.openExternal(url);
  });
  // The Sessions and views IPC register here from their own files.
  const ext = { handle, store, ptys, meta, launcher, status, send: (channel: string, payload: unknown) => mainWindow?.webContents.send(channel, payload) };
  registerSessionsIpc(ext);
  registerViewsIpc(ext);
}

/** Windows that block quitting without a question. `idle` and `exited` do not. */
function blockingWindows(): Win[] {
  const st = status?.current() ?? {};
  return store.get().windows.filter((w) => st[w.id]?.status === 'busy' || st[w.id]?.status === 'needs-you');
}

async function askQuit(blocking: Win[]): Promise<boolean> {
  const lines = blocking.map((w) => `• ${w.title} (${status.current()[w.id]?.status === 'busy' ? 'busy' : 'needs you'})`);
  const opts = {
    type: 'warning' as const,
    title: 'Quit Anubis?',
    message: blocking.length === 1 ? 'A session is still working or waiting for you.' : `${blocking.length} sessions are still working or waiting for you.`,
    detail: `${lines.join('\n')}\n\nQuitting ends every shell (SIGHUP). Each session can be resumed after the next start.`,
    buttons: ['Cancel', 'Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const res = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts);
  return res.response === 1;
}

/** Asks once (a second request while the question is open is ignored); quits on yes. */
function requestQuit(blocking: Win[]): void {
  if (askingQuit) return;
  askingQuit = true;
  log('info', 'quit asked', { blocking: blocking.length });
  void askQuit(blocking)
    .then((yes) => {
      if (!yes) return log('info', 'quit cancelled');
      quitConfirmed = true;
      app.quit();
    })
    .finally(() => {
      askingQuit = false;
    });
}

/** True when the quit (or window close) may go ahead now; otherwise the question is shown. */
function mayQuit(): boolean {
  if (quitConfirmed) return true;
  const blocking = blockingWindows();
  if (blocking.length === 0) return true;
  requestQuit(blocking);
  return false;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#0d0f13',
    title: 'Anubis',
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js')),
  });
  hardenWebContents(mainWindow.webContents, (url) => void shell.openExternal(url));
  mainWindow.on('close', (e) => {
    if (!mayQuit()) e.preventDefault();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(indexHtml);
}

app.on('web-contents-created', (_e, wc) => {
  hardenWebContents(wc, (url) => void shell.openExternal(url));
});

app.whenReady().then(() => {
  initLog(join(app.getPath('userData'), 'logs'));
  log('info', 'app start', { version: app.getVersion(), electron: process.versions.electron ?? '' });
  store = new Store(join(app.getPath('userData'), 'state.json'));
  const claudePath = findClaude();
  claudeVersion = readClaudeVersion(claudePath);
  status = new StatusEngine({ store, ptys, claudePath, pushStatuses, pushWindows, onNeedsYou: notifyNeedsYou });
  launcher = new Launcher({ ptys, store, pushWindows, onTyped: (winId) => status.markTyped(winId) });
  status.start();
  meta = new MetaBridge({
    store,
    ptys,
    launch: (winId, spec) => launcher.launch(winId, spec),
    statusOf: (winId) => status.statusOf(winId),
    pushCards: (cards: LaunchCard[]) => mainWindow?.webContents.send('meta:cards', cards),
    reveal: (winId) => mainWindow?.webContents.send('window:reveal', winId),
  });
  meta.start();
  jira = new JiraService({ store, crypto: electronCrypto });
  void safeStorage.isAsyncEncryptionAvailable().then((ok) => log('info', 'secret store', { backend: electronCrypto.backend(), available: ok }));
  hardenSession(session.defaultSession);
  registerIpc();
  createWindow();
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('before-quit', (e) => {
  if (!store || !status) return;
  if (!mayQuit()) {
    e.preventDefault();
    return;
  }
  quitConfirmed = true;
  quitting = true;
  status?.stop();
  meta?.stop();
  store?.flush();
  ptys.closeAll();
  log('info', 'app quit');
});

app.on('window-all-closed', () => {
  app.quit();
});
