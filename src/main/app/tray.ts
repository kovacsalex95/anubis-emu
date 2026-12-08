import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';

/**
 * The tray icon and how the app finds out whether there is a tray at all (decisions.md "Close hides, Quit quits").
 * Electron cannot tell whether its tray icon is visible, so Linux asks the session bus whether a StatusNotifierItem
 * watcher is there (KDE has one; stock GNOME has none without the AppIndicator extension).
 */

/** The bus name a StatusNotifierItem host owns: Electron's Linux tray icon registers with it. */
export const SNI_WATCHER = 'org.kde.StatusNotifierWatcher';
export const TRAY_PROBE_TIMEOUT_MS = 2000;

/** `NameHasOwner`'s answer, as `gdbus` (`(true,)`) or `dbus-send --print-reply` (`boolean true`) prints it. */
export function parseNameHasOwner(stdout: string): boolean {
  return /^\s*\(true,\)\s*$/.test(stdout) || /^\s*boolean true\s*$/m.test(stdout);
}

export type Run = (cmd: string, args: string[], timeoutMs: number) => Promise<string>;

/** `execFile` with a timeout and no shell; rejects on any failure (missing program, timeout, exit code). */
export const runProbe: Run = (cmd, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

const PROBES: [string, string[]][] = [
  ['gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', SNI_WATCHER]],
  ['dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.NameHasOwner', `string:${SNI_WATCHER}`]],
];

/**
 * Whether the desktop shows tray icons. macOS (the menu bar) and Windows (the notification area) always do. Linux
 * asks D-Bus with `gdbus`, else `dbus-send`; any failure (no bus, neither program, a timeout) counts as no tray, so
 * close then minimizes rather than hiding the window with no way back.
 */
export async function detectTray(platform: NodeJS.Platform, run: Run = runProbe): Promise<boolean> {
  if (platform === 'darwin' || platform === 'win32') return true;
  for (const [cmd, args] of PROBES) {
    try {
      return parseNameHasOwner(await run(cmd, args, TRAY_PROBE_TIMEOUT_MS));
    } catch {
      // That program is missing or failed: try the next one.
    }
  }
  return false;
}

/**
 * Tests only: `ANUBIS_TRAY=none` or `yes` decides instead of D-Bus, honoured only by an unpackaged build (as
 * `ANUBIS_USER_DATA` is). Anything else: null (detect).
 */
export function trayOverride(packaged: boolean, value: string | undefined): boolean | null {
  if (packaged) return null;
  if (value === 'none') return false;
  if (value === 'yes') return true;
  return null;
}

export type TrayHandlers = { show: () => void; quit: () => void };

/** The tray icon's menu: Show, then Quit application (which asks first when sessions are busy). */
export function trayMenuTemplate(h: TrayHandlers): MenuItemConstructorOptions[] {
  return [
    { label: 'Show', click: () => h.show() },
    { type: 'separator' },
    { label: 'Quit application', click: () => h.quit() },
  ];
}

/** The part of Electron's `Tray` the app uses, so a unit test can pass a fake one. */
export interface TrayLike {
  setToolTip(text: string): void;
  setContextMenu(menu: unknown): void;
  on(event: 'click', listener: () => void): unknown;
}

/** A click shows the window; right-click opens the menu. */
export function setUpTray<T extends TrayLike>(tray: T, title: string, h: TrayHandlers, buildMenu: (t: MenuItemConstructorOptions[]) => unknown): T {
  tray.setToolTip(title);
  tray.setContextMenu(buildMenu(trayMenuTemplate(h)));
  tray.on('click', () => h.show());
  return tray;
}

/**
 * Where the app finds its icons at run time. Packaged, electron-builder puts them beside the asar (`resources/`);
 * unpackaged (dev, tests), a distribution's PNG is staged in `out/distribution/`, and the app's own files are in
 * `build/`.
 */
export type IconPlaces = { packaged: boolean; resourcesPath: string; stagedDir: string; appPath: string; exists: (p: string) => boolean };

/** The app's own tray files (`build/tray`, made by `pnpm icons`; packaged in `resources/tray`). */
export const TRAY_FILES = ['trayTemplate.png', 'tray.ico', 'tray-32.png', 'tray-64.png'] as const;

/**
 * The app's own tray file for a platform: macOS a template image (black, with `@2x` beside it, which Electron loads
 * on its own), Windows an ICO (Windows picks the size for the display's scale), Linux 32 px, or 64 px on a scaled
 * display (`scale` is the primary display's scale factor).
 */
export function trayFileName(platform: NodeJS.Platform, scale: number): (typeof TRAY_FILES)[number] {
  if (platform === 'darwin') return 'trayTemplate.png';
  if (platform === 'win32') return 'tray.ico';
  return scale > 1 ? 'tray-64.png' : 'tray-32.png';
}

/**
 * The app's icon as one PNG: a distribution's own when it has one, else the app's 256 px icon. Packaged it is
 * `resources/icon.png` (electron-builder.ts copies whichever applies); unpackaged, the staged distribution PNG, else
 * `build/icons/256x256.png`. The Linux window icon, and the tray when there are no tray files.
 */
export function appIconPath(o: IconPlaces): string {
  if (o.packaged) return join(o.resourcesPath, 'icon.png');
  const staged = join(o.stagedDir, 'icon.png');
  return o.exists(staged) ? staged : join(o.appPath, 'build', 'icons', '256x256.png');
}

/**
 * The tray's icon file. The app's own tray file for the platform when the build has one: every build but a
 * distribution that brings its own PNG. That PNG is used as before: packaged, there are no tray files beside it;
 * unpackaged, the staged PNG wins.
 */
export function trayIconPath(o: IconPlaces & { platform: NodeJS.Platform; scale: number }): string {
  const name = trayFileName(o.platform, o.scale);
  if (o.packaged) {
    const own = join(o.resourcesPath, 'tray', name);
    return o.exists(own) ? own : appIconPath(o);
  }
  const staged = join(o.stagedDir, 'icon.png');
  return o.exists(staged) ? staged : join(o.appPath, 'build', 'tray', name);
}

/** Whether a tray file is one of the app's own, drawn for the tray (as opposed to a distribution's app icon). */
export function isOwnTrayFile(file: string): boolean {
  return (TRAY_FILES as readonly string[]).includes(basename(file));
}

/**
 * The size to scale the tray icon to, or null to use the file as it is. The app's own tray files are drawn at their
 * sizes, and scaling the macOS one would drop its `@2x` and its template look. A distribution's PNG (1024 px or so)
 * is scaled down once.
 */
export function trayIconSize(platform: NodeJS.Platform, file: string): number | null {
  if (isOwnTrayFile(file)) return null;
  if (platform === 'darwin') return 18;
  if (platform === 'win32') return 32;
  return 64;
}

/** macOS draws the app's own tray file as a template image: black turned to the menu bar's colour, light or dark. */
export function trayIsTemplate(platform: NodeJS.Platform, file: string): boolean {
  return platform === 'darwin' && basename(file) === 'trayTemplate.png';
}

/** The Linux window icon's size: a distribution's large PNG is scaled down, as the window manager stores it whole. */
export const WINDOW_ICON_PX = 256;
