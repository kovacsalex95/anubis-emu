import { app, dialog, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray, type NativeImage } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMainWindow, Notifier, QuitGuard } from './app/lifecycle';
import { Page } from './app/page';
import { installMenu } from './app/menu';
import { createServices } from './app/services';
import { DIST, stagedDir } from './distribution';
import { appIconPath, detectTray, setUpTray, trayIconPath, trayIconSize, trayIsTemplate, trayOverride, WINDOW_ICON_PX, type IconPlaces } from './app/tray';
import { registerWindowIpc } from './app/windowIpc';
import { onSessionEndSignals } from './app/signals';
import { chromeMode, closeAction } from '../shared/windowChrome';
import { toPlatform } from '../shared/shortcuts';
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
/** Whether close may hide the window: until the tray probe answers, it minimizes (always a way back). */
let hasTray = false;
/** The tray icon, kept referenced: a collected `Tray` vanishes from the tray. */
const trays: Tray[] = [];

/**
 * The close button, the system's or the app's: hide to the tray, or minimize where there is none. It never quits
 * and never asks; only a real quit does (decisions.md "Close hides, Quit quits").
 */
function closeToBackground(): void {
  const w = page.window;
  if (!w) return;
  if (closeAction(toPlatform(process.platform), hasTray) === 'minimize') return w.minimize();
  // macOS: hiding a full-screen window leaves a black Space behind; leave full screen first.
  if (w.isFullScreen()) {
    w.once('leave-full-screen', () => w.hide());
    w.setFullScreen(false);
    return;
  }
  w.hide();
}

/** Where the icons are on this machine (tray.ts `IconPlaces`). */
function iconPlaces(): IconPlaces {
  // The repo root from out/main, not `app.getAppPath()`: the tests start `electron out/main/index.js`, whose app path is
  // out/main.
  return { packaged: app.isPackaged, resourcesPath: process.resourcesPath, stagedDir: stagedDir(app.isPackaged, process.resourcesPath, __dirname), appPath: join(__dirname, '..', '..'), exists: existsSync };
}

/**
 * The Linux window icon (X11 `_NET_WM_ICON`; decisions.md "The app icon" for what Wayland shows). macOS and Windows
 * take the icon from the app bundle and the exe, so they get none here.
 */
function windowIcon(): NativeImage | undefined {
  if (process.platform !== 'linux') return undefined;
  const img = nativeImage.createFromPath(appIconPath(iconPlaces()));
  if (img.isEmpty()) return undefined;
  return img.getSize().width > WINDOW_ICON_PX ? img.resize({ width: WINDOW_ICON_PX, height: WINDOW_ICON_PX }) : img;
}

/** The tray icon, where the desktop shows one (`detectTray`); tests may decide with `ANUBIS_TRAY`. */
async function startTray(): Promise<void> {
  hasTray = trayOverride(app.isPackaged, process.env.ANUBIS_TRAY) ?? (await detectTray(process.platform));
  log('info', 'tray', { available: hasTray });
  if (!hasTray) return;
  const file = trayIconPath({ ...iconPlaces(), platform: process.platform, scale: screen.getPrimaryDisplay().scaleFactor });
  const px = trayIconSize(process.platform, file);
  const loaded = nativeImage.createFromPath(file);
  const icon = px === null ? loaded : loaded.resize({ width: px, height: px });
  if (trayIsTemplate(process.platform, file)) icon.setTemplateImage(true);
  log('info', 'tray icon', { file: basename(file), empty: icon.isEmpty() });
  trays.push(setUpTray(new Tray(icon), DIST.title, { show: () => page.show(), quit: () => app.quit() }, (t) => Menu.buildFromTemplate(t)));
}

app.on('web-contents-created', (_e, wc) => {
  hardenWebContents(wc, (url) => void shell.openExternal(url));
});

if (process.platform === 'win32') app.setAppUserModelId(DIST.appId);

app.whenReady().then(async () => {
  // Linux and macOS: a logout or shutdown ends with SIGTERM (or SIGHUP). Quit at once, with no question, as Windows'
  // `session-end` does (decisions.md "Close hides, Quit quits"). Registered here, not at load: Chromium installs its
  // own handlers after the main script has run, and the last one installed wins. Until the guard exists there is
  // nothing to ask about, so a plain quit does.
  onSessionEndSignals(process, process.platform, (signal) => (quit ? quit.endSession(signal) : app.quit()));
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
  // The frame is fixed when the window is made: the setting takes effect after a restart.
  const mode = chromeMode(toPlatform(process.platform), services.store.get().settings.ui.systemFrame);
  const handle = makeHandle(ipcMain, makeSenderCheck(isAppUrl));
  registerIpc(handle, services, () => guard.quitting);
  registerWindowIpc(handle, page, mode, () => app.quit());
  createMainWindow(page, {
    preload: join(__dirname, '../preload/index.js'),
    load: (w) => void (devUrl ? w.loadURL(devUrl) : w.loadFile(indexHtml)),
    mode,
    icon: windowIcon(),
    onClose: (e) => {
      // A real quit (its question already answered) closes the window; anything else only puts it away.
      if (guard.quitting) return;
      e.preventDefault();
      closeToBackground();
    },
    onSessionEnd: () => guard.endSession('session-end'),
    size: {
      stored: () => services.store.get().windowSize,
      // A size still pending when the app quits is saved after `stop()` wrote the file, so it writes at once.
      save: (windowSize) => void services.store.update((s) => ({ ...s, windowSize }), { flush: guard.quitting }),
    },
  });
  void startTray().catch((err: unknown) => log('warn', 'tray failed', { error: err instanceof Error ? err.message : String(err) }));
});

// A second start (the menu entry, the desktop file) brings back a hidden or minimized window: the way back when
// there is no tray icon.
app.on('second-instance', () => page.show());
// macOS: clicking the Dock icon brings back the hidden window.
app.on('activate', () => page.show());

app.on('before-quit', (e) => quit?.onBeforeQuit(e));

app.on('window-all-closed', () => {
  app.quit();
});
