import { execFile } from 'node:child_process';
import { join } from 'node:path';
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

/** The icon's size in the tray: the build's icon is large (1024 px) and is scaled down once. */
export function trayIconSize(platform: NodeJS.Platform): number {
  if (platform === 'darwin') return 18;
  if (platform === 'win32') return 32;
  return 64;
}

/**
 * The tray's icon file: the build's icon (a distribution's when it has one). Packaged, electron-builder copies it to
 * `resources/icon.png`; unpackaged (dev, tests), the staged distribution icon (`out/distribution/icon.png`), else
 * the app's own `build/icon.png`.
 */
export function trayIconPath(o: { packaged: boolean; resourcesPath: string; stagedDir: string; appPath: string; exists: (p: string) => boolean }): string {
  if (o.packaged) return join(o.resourcesPath, 'icon.png');
  const staged = join(o.stagedDir, 'icon.png');
  return o.exists(staged) ? staged : join(o.appPath, 'build', 'icon.png');
}
