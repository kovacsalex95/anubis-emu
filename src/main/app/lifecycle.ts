import { app, BrowserWindow, dialog, Notification, screen, shell } from 'electron';
import type { Notifications, Win } from '../../shared/state';
import { initialSize, MIN_SIZE, SizeSaver, type Size } from '../../shared/windowSize';
import { frameOptions, type ChromeMode } from '../../shared/windowChrome';
import { DIST } from '../distribution';
import { log } from '../log';
import { hardenWebContents, secureWebPreferences } from '../security';
import type { Page } from './page';
import type { Services } from './services';

/** At most one "finished" notification per window in this time (a session can go busy → idle often). */
export const FINISHED_THROTTLE_MS = 30_000;

/**
 * Desktop notifications while the app is not focused: a window needs the user, or a session finished a turn.
 * Clicking one shows the window.
 */
export class Notifier {
  private readonly lastFinished = new Map<string, number>();

  constructor(
    private readonly page: Page,
    private readonly settings: () => Notifications,
    private readonly now: () => number = Date.now,
  ) {}

  private show(win: Win, body: string): void {
    if (this.page.isFocused() || !Notification.isSupported()) return;
    const n = new Notification({ title: win.title, body, silent: false });
    n.on('click', () => this.page.reveal(win.id));
    n.show();
  }

  needsYou(win: Win): void {
    if (!this.settings().needsYou) return;
    this.show(win, 'needs you');
    log('info', 'needs-you notification', { winId: win.id });
  }

  finished(win: Win): void {
    if (!this.settings().finished || this.page.isFocused()) return;
    const now = this.now();
    if (now - (this.lastFinished.get(win.id) ?? -Infinity) < FINISHED_THROTTLE_MS) return;
    this.lastFinished.set(win.id, now);
    this.show(win, 'finished');
  }
}

/** What `createMainWindow` needs to remember the window's size (decisions.md "The window's size is remembered, not its place"). */
export type SizeMemory = { stored: () => Size | undefined; save: (size: Size) => void };

/**
 * The app's window, at the stored size clamped to the work area of the display under the pointer (where window
 * managers usually open a new window). Its position is never stored or set: the window manager places it.
 * `mode` decides its frame (decisions.md "The window's own title bar"); `onClose` runs for every close request, and
 * may cancel it (close hides or minimizes unless the app is quitting).
 */
export function createMainWindow(
  page: Page,
  opts: {
    preload: string;
    load: (w: BrowserWindow) => void;
    onClose: (e: Electron.Event) => void;
    /** Windows is shutting down or logging off: the app must quit now, with no question. */
    onSessionEnd: () => void;
    size: SizeMemory;
    mode: ChromeMode;
    /** The Linux window icon; macOS and Windows take theirs from the app. */
    icon?: Electron.NativeImage | undefined;
  },
): BrowserWindow {
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize;
  const { width, height } = initialSize(opts.size.stored(), workArea);
  const win = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(MIN_SIZE.width, width),
    minHeight: Math.min(MIN_SIZE.height, height),
    backgroundColor: '#0d0f13',
    title: DIST.title,
    autoHideMenuBar: true,
    ...(opts.icon ? { icon: opts.icon } : {}),
    ...frameOptions(opts.mode),
    webPreferences: secureWebPreferences(opts.preload),
  });
  hardenWebContents(win.webContents, (url) => void shell.openExternal(url));
  const saver = new SizeSaver(
    () => {
      if (win.isDestroyed()) return null;
      const [w, h] = win.getSize();
      return { maximized: win.isMaximized(), fullScreen: win.isFullScreen(), minimized: win.isMinimized(), size: { width: w ?? 0, height: h ?? 0 } };
    },
    opts.size.stored,
    opts.size.save,
  );
  win.on('resize', () => saver.resized());
  win.on('close', (e) => {
    saver.flush();
    opts.onClose(e);
  });
  win.on('session-end', () => opts.onSessionEnd());
  // The maximize button's icon follows the window, whoever maximized it (the button, a double-click, the WM).
  const pushMaximized = () => page.send('window:maximized', win.isMaximized());
  win.on('maximize', pushMaximized);
  win.on('unmaximize', pushMaximized);
  page.attach(win);
  opts.load(win);
  return win;
}

/**
 * Quitting ends every shell. While a session is busy or waiting for the user, quitting asks first; a second request
 * while the question is open is ignored. Only a real quit gets here (Quit application, the tray's Quit, ⌘Q): closing
 * the window hides or minimizes it and never asks (decisions.md "Close hides, Quit quits").
 */
export class QuitGuard {
  private confirmed = false;
  private asking = false;
  quitting = false;

  constructor(private readonly s: Services) {}

  /** Windows that block quitting without a question. `idle` and `exited` do not. */
  private blocking(): Win[] {
    const st = this.s.status.current();
    return this.s.store.get().windows.filter((w) => st[w.id]?.status === 'busy' || st[w.id]?.status === 'needs-you');
  }

  private async ask(blocking: Win[]): Promise<boolean> {
    const st = this.s.status.current();
    const lines = blocking.map((w) => `• ${w.title} (${st[w.id]?.status === 'busy' ? 'busy' : 'needs you'})`);
    const opts = {
      type: 'warning' as const,
      title: `Quit ${DIST.title}?`,
      message: blocking.length === 1 ? 'A session is still working or waiting for you.' : `${blocking.length} sessions are still working or waiting for you.`,
      detail: `${lines.join('\n')}\n\nQuitting ends every shell. Each session can be resumed after the next start.`,
      buttons: ['Cancel', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const parent = this.s.page.window;
    const res = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    return res.response === 1;
  }

  /** True when the quit may go ahead now; otherwise the question is shown. */
  mayQuit(): boolean {
    if (this.confirmed) return true;
    const blocking = this.blocking();
    if (blocking.length === 0) return true;
    if (this.asking) return false;
    this.asking = true;
    log('info', 'quit asked', { blocking: blocking.length });
    void this.ask(blocking)
      .then((yes) => {
        if (!yes) return log('info', 'quit cancelled');
        this.confirmed = true;
        app.quit();
      })
      .finally(() => {
        this.asking = false;
      });
    return false;
  }

  /**
   * The session is ending (Windows shutdown or log-off, or SIGTERM/SIGHUP on Linux and macOS): quit without asking,
   * as the OS will not wait. State is still saved and the shells still end, through `onBeforeQuit`.
   */
  endSession(reason: string): void {
    log('info', 'session end', { reason });
    this.confirmed = true;
    app.quit();
  }

  /** `before-quit`: stops everything once the quit is allowed. */
  onBeforeQuit(e: Electron.Event): void {
    if (!this.mayQuit()) {
      e.preventDefault();
      return;
    }
    this.confirmed = true;
    if (this.quitting) return;
    this.quitting = true;
    this.s.stop();
    log('info', 'app quit');
  }
}
