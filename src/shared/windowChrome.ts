import type { Platform } from './shortcuts';

/**
 * The app window's frame and title bar (decisions.md "The window's own title bar"). Pure: main turns it into
 * `BrowserWindow` options, and the page into the workspace bar's layout.
 *
 * - `custom`: no frame; the workspace bar is the title bar and draws minimize, maximize and close (Linux).
 * - `inset`: the native traffic lights over the bar's left end (macOS, `hiddenInset`).
 * - `overlay`: the native caption buttons over the bar's right end (Windows, `titleBarOverlay`, which keeps Snap
 *   Layouts).
 * - `system`: the system's own frame ("Use the system window frame"); the bar is no title bar.
 */
export type ChromeMode = 'custom' | 'inset' | 'overlay' | 'system';

export function chromeMode(platform: Platform, systemFrame: boolean): ChromeMode {
  if (systemFrame) return 'system';
  if (platform === 'darwin') return 'inset';
  if (platform === 'win32') return 'overlay';
  return 'custom';
}

/** What the page needs to lay out the bar: read once at start (the frame cannot change without a restart). */
export type WindowChrome = { mode: ChromeMode; maximized: boolean };

/** The bar's height (tokens.css `--wsbar-h`): the Windows overlay's buttons are drawn this tall. */
export const TITLE_BAR_HEIGHT = 36;

/** The colours the Windows overlay is drawn in: the bar's own (tokens.css `--bg-0`, `--fg-2`). */
export const OVERLAY_COLORS = { color: '#0d0f13', symbolColor: '#a3aab8' } as const;

export type FrameOptions =
  | { frame: false }
  | { titleBarStyle: 'hiddenInset'; trafficLightPosition: { x: number; y: number } }
  | { titleBarStyle: 'hidden'; titleBarOverlay: { color: string; symbolColor: string; height: number } }
  | Record<string, never>;

/** The `BrowserWindow` options for a mode. `system` adds nothing: the window is framed as it always was. */
export function frameOptions(mode: ChromeMode): FrameOptions {
  switch (mode) {
    case 'custom':
      return { frame: false };
    case 'inset':
      // The traffic lights (12 px tall) centred in the bar.
      return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: (TITLE_BAR_HEIGHT - 12) / 2 } };
    case 'overlay':
      return { titleBarStyle: 'hidden', titleBarOverlay: { ...OVERLAY_COLORS, height: TITLE_BAR_HEIGHT } };
    case 'system':
      return {};
  }
}

/** The bar is the window's drag region, unless the system frame is used (the frame has its own). */
export const isDragRegion = (mode: ChromeMode): boolean => mode !== 'system';

/** The bar draws its own minimize, maximize and close only where nothing native does. */
export const hasCustomButtons = (mode: ChromeMode): boolean => mode === 'custom';

/**
 * What the close button (the app's or the system's) does. It never quits: with a tray the window hides there (on
 * macOS the menu-bar icon and the Dock bring it back); with none it is minimized, so there is always a way back.
 */
export type CloseAction = 'hide' | 'minimize';

export function closeAction(platform: Platform, hasTray: boolean): CloseAction {
  if (platform === 'darwin') return 'hide';
  return hasTray ? 'hide' : 'minimize';
}
