import type { BrowserWindow, MessagePortMain } from 'electron';

/**
 * The app's one page (its BrowserWindow), as the rest of main sees it: pushes to the page and a few window facts.
 * Every call is a no-op while there is no window (before it opens, after it closed).
 */
export class Page {
  private win: BrowserWindow | null = null;

  attach(win: BrowserWindow): void {
    this.win = win;
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
  }

  get window(): BrowserWindow | null {
    return this.win;
  }

  send(channel: string, payload: unknown): void {
    this.win?.webContents.send(channel, payload);
  }

  postPort(channel: string, payload: unknown, port: MessagePortMain): void {
    this.win?.webContents.postMessage(channel, payload, [port]);
  }

  isFocused(): boolean {
    return !!this.win?.isFocused();
  }

  /** Brings the app window back from the tray, the taskbar or behind other windows, and focuses it. */
  show(): void {
    const w = this.win;
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  }

  /** Brings the app to the front and shows that window. */
  reveal(winId: string): void {
    if (!this.win) return;
    this.show();
    this.send('window:reveal', winId);
  }
}
