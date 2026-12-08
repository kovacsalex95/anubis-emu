import { app, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMainWindow, Notifier, QuitGuard } from './app/lifecycle';
import { Page } from './app/page';
import { installMenu } from './app/menu';
import { createServices } from './app/services';
import { DIST } from './distribution';
import { createHost, setHost } from './host';
import { DISTRO_RE } from './host/wsl';
import { makeHandle, makeSenderCheck } from './ipc';
import { registerIpc } from './ipc/core';
import { bundledProviderDirs, metaSource } from './providers/ipc';
import type { TokenCrypto } from './jira/service';
import { fakeCrypto, fakeJiraFetch } from './jira/fake';
import { initLog, log } from './log';
import { hardenSession, hardenWebContents } from './security';

app.enableSandbox();
// A distribution's name is the app's name: the userData folder and the secret-store key follow it. A packaged build
// already carries it (package.json); an unpackaged one (dev, tests) is renamed here, before anything reads either.
if (app.getName() !== DIST.name) {
  app.setName(DIST.name);
  app.setPath('userData', join(app.getPath('appData'), DIST.name));
}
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

/** safeStorage. Linux names its backend (KWallet, GNOME Keyring, or plain text); macOS uses the Keychain, Windows DPAPI. */
const electronCrypto: TokenCrypto = {
  backend: () => (process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform === 'darwin' ? 'keychain' : 'dpapi'),
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: async (plain) => {
    const buf = await safeStorage.encryptStringAsync(plain);
    // Chromium on Linux: `v10` = its built-in fallback key (no keyring), `v11` = a key from the keyring.
    if (process.platform === 'linux' && buf.subarray(0, 3).toString() !== 'v11') throw new Error('weak');
    return buf;
  },
  decrypt: async (cipher) => (await safeStorage.decryptStringAsync(cipher)).result,
};

/** The WSL distro chosen in Settings, read before the Host starts (it decides where state.json's defaults point). */
function configuredDistro(stateFile: string): string | undefined {
  try {
    const d = (JSON.parse(readFileSync(stateFile, 'utf8')) as { settings?: { wslDistro?: unknown } }).settings?.wslDistro;
    return typeof d === 'string' && DISTRO_RE.test(d) ? d : undefined;
  } catch {
    return undefined;
  }
}

/** Tests only: an unpackaged build started with `ANUBIS_FAKE_JIRA=<fixture.json>` talks to a fake Jira (jira/fake.ts). */
const fakeJira = !app.isPackaged && process.env.ANUBIS_FAKE_JIRA ? process.env.ANUBIS_FAKE_JIRA : null;

const page = new Page();
let quit: QuitGuard | null = null;

app.on('web-contents-created', (_e, wc) => {
  hardenWebContents(wc, (url) => void shell.openExternal(url));
});

if (process.platform === 'win32') app.setAppUserModelId(DIST.appId);

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  initLog(join(userData, 'logs'));
  log('info', 'app start', { version: app.getVersion(), electron: process.versions.electron ?? '', platform: process.platform });
  installMenu(process.platform);
  const distro = process.platform === 'win32' ? configuredDistro(join(userData, 'state.json')) : undefined;
  const host = createHost(process.platform, distro ? { distro } : {});
  try {
    await host.init();
  } catch (err) {
    log('error', 'host unavailable', { kind: host.kind });
    dialog.showErrorBox(`${DIST.title} cannot start its shells`, err instanceof Error ? err.message : String(err));
    app.exit(1);
    return;
  }
  setHost(host);
  const services = await createServices({
    userData,
    host,
    crypto: fakeJira ? fakeCrypto : electronCrypto,
    ...(fakeJira ? { jiraFetch: fakeJiraFetch(fakeJira) } : {}),
    page,
    onNeedsYou: (win) => notifier.needsYou(win),
    onFinished: (win) => notifier.finished(win),
    metaSrc: metaSource(),
    preset: DIST.settings,
    bundledProviders: bundledProviderDirs(),
    appVersion: app.getVersion(),
  });
  const notifier = new Notifier(page, () => services.store.get().settings.notifications);
  const guard = new QuitGuard(services);
  quit = guard;
  services.start();
  void safeStorage.isAsyncEncryptionAvailable().then((ok) => log('info', 'secret store', { backend: electronCrypto.backend(), available: ok }));
  hardenSession(session.defaultSession);
  registerIpc(makeHandle(ipcMain, makeSenderCheck(isAppUrl)), services, () => guard.quitting);
  createMainWindow(page, {
    preload: join(__dirname, '../preload/index.js'),
    load: (w) => void (devUrl ? w.loadURL(devUrl) : w.loadFile(indexHtml)),
    onClose: (e) => {
      if (!guard.mayQuit()) e.preventDefault();
    },
    size: {
      stored: () => services.store.get().windowSize,
      // A size still pending when the app quits is saved after `stop()` wrote the file, so it writes at once.
      save: (windowSize) => void services.store.update((s) => ({ ...s, windowSize }), { flush: guard.quitting }),
    },
  });
});

app.on('second-instance', () => {
  const w = page.window;
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.focus();
});

app.on('before-quit', (e) => quit?.onBeforeQuit(e));

app.on('window-all-closed', () => {
  app.quit();
});
