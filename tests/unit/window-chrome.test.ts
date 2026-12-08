import { describe, expect, it, vi } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromeMode, closeAction, frameOptions, hasCustomButtons, isDragRegion, TITLE_BAR_HEIGHT } from '../../src/shared/windowChrome';
import { appIconPath, detectTray, parseNameHasOwner, setUpTray, TRAY_FILES, trayFileName, trayIconPath, trayIconSize, trayIsTemplate, trayMenuTemplate, trayOverride, type Run, type TrayLike } from '../../src/main/app/tray';

describe('the window frame', () => {
  it('is the app’s own per platform, unless the system frame is chosen', () => {
    expect(chromeMode('linux', false)).toBe('custom');
    expect(chromeMode('darwin', false)).toBe('inset');
    expect(chromeMode('win32', false)).toBe('overlay');
    for (const p of ['linux', 'darwin', 'win32'] as const) expect(chromeMode(p, true)).toBe('system');
  });
  it('gives each mode its BrowserWindow options', () => {
    expect(frameOptions('custom')).toEqual({ frame: false });
    expect(frameOptions('inset')).toMatchObject({ titleBarStyle: 'hiddenInset' });
    expect(frameOptions('overlay')).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#0d0f13', symbolColor: '#a3aab8', height: TITLE_BAR_HEIGHT } });
    expect(frameOptions('system')).toEqual({});
  });
  it('draws its own buttons only on Linux, and is a drag region unless framed', () => {
    expect(hasCustomButtons('custom')).toBe(true);
    for (const m of ['inset', 'overlay', 'system'] as const) expect(hasCustomButtons(m)).toBe(false);
    for (const m of ['custom', 'inset', 'overlay'] as const) expect(isDragRegion(m)).toBe(true);
    expect(isDragRegion('system')).toBe(false);
  });
});

describe('the close button', () => {
  it('hides to the tray where there is one, else minimizes; macOS always hides', () => {
    expect(closeAction('linux', true)).toBe('hide');
    expect(closeAction('linux', false)).toBe('minimize');
    expect(closeAction('win32', true)).toBe('hide');
    expect(closeAction('darwin', false)).toBe('hide');
  });
});

describe('tray detection', () => {
  it('reads gdbus and dbus-send answers', () => {
    expect(parseNameHasOwner('(true,)\n')).toBe(true);
    expect(parseNameHasOwner('(false,)\n')).toBe(false);
    expect(parseNameHasOwner('method return time=1 sender=org.freedesktop.DBus\n   boolean true\n')).toBe(true);
    expect(parseNameHasOwner('method return\n   boolean false\n')).toBe(false);
    expect(parseNameHasOwner('')).toBe(false);
    expect(parseNameHasOwner('Error: something (true,)')).toBe(false);
  });
  it('asks D-Bus for the StatusNotifierItem watcher on Linux, with a timeout', async () => {
    const run = vi.fn<Run>(async () => '(true,)\n');
    expect(await detectTray('linux', run)).toBe(true);
    const [cmd, args, timeout] = run.mock.calls[0]!;
    expect(cmd).toBe('gdbus');
    expect(args).toContain('org.kde.StatusNotifierWatcher');
    expect(timeout).toBeGreaterThan(0);
  });
  it('falls back to dbus-send, and counts any failure as no tray', async () => {
    const fallback = vi.fn<Run>(async (cmd) => (cmd === 'gdbus' ? Promise.reject(new Error('ENOENT')) : 'boolean true'));
    expect(await detectTray('linux', fallback)).toBe(true);
    expect(fallback.mock.calls.map((c) => c[0])).toEqual(['gdbus', 'dbus-send']);
    expect(await detectTray('linux', async () => Promise.reject(new Error('timeout')))).toBe(false);
    expect(await detectTray('linux', async () => '(false,)')).toBe(false);
  });
  it('needs no probe on macOS and Windows', async () => {
    const run = vi.fn<Run>();
    expect(await detectTray('darwin', run)).toBe(true);
    expect(await detectTray('win32', run)).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });
  it('lets an unpackaged build (tests) decide with ANUBIS_TRAY; a packaged one ignores it', () => {
    expect(trayOverride(false, 'none')).toBe(false);
    expect(trayOverride(false, 'yes')).toBe(true);
    expect(trayOverride(false, undefined)).toBeNull();
    expect(trayOverride(false, 'maybe')).toBeNull();
    expect(trayOverride(true, 'none')).toBeNull();
  });
});

class FakeTray implements TrayLike {
  tip = '';
  menu: unknown = null;
  clicks: (() => void)[] = [];
  setToolTip(t: string) {
    this.tip = t;
  }
  setContextMenu(m: unknown) {
    this.menu = m;
  }
  on(_e: 'click', l: () => void) {
    this.clicks.push(l);
    return this;
  }
}

describe('the tray icon', () => {
  it('has Show, a separator and Quit application, each wired to its handler', () => {
    const h = { show: vi.fn(), quit: vi.fn() };
    const t = trayMenuTemplate(h);
    expect(t.map((i) => i.label ?? i.type)).toEqual(['Show', 'separator', 'Quit application']);
    t[0]!.click!({} as never, undefined, {} as never);
    expect(h.show).toHaveBeenCalledOnce();
    t[2]!.click!({} as never, undefined, {} as never);
    expect(h.quit).toHaveBeenCalledOnce();
  });
  it('shows the window on a click, and carries the menu and the app’s title', () => {
    const h = { show: vi.fn(), quit: vi.fn() };
    const tray = setUpTray(new FakeTray(), 'Anubis', h, (template) => ({ built: template.length }));
    expect(tray.tip).toBe('Anubis');
    expect(tray.menu).toEqual({ built: 3 });
    tray.clicks.forEach((c) => c());
    expect(h.show).toHaveBeenCalledOnce();
    expect(h.quit).not.toHaveBeenCalled();
  });
});

describe('the tray and window icon files', () => {
  const base = { resourcesPath: '/opt/app/resources', stagedDir: '/src/out/distribution', appPath: '/src' };
  const PLATFORMS: [NodeJS.Platform, number, string][] = [
    ['darwin', 2, 'trayTemplate.png'],
    ['win32', 1.5, 'tray.ico'],
    ['linux', 1, 'tray-32.png'],
    ['linux', 2, 'tray-64.png'],
  ];
  /** A file system that has exactly these files. */
  const fs = (...files: string[]) => (p: string) => files.includes(p);

  it('picks the platform’s own tray file', () => {
    expect(PLATFORMS.map(([p, scale]) => trayFileName(p, scale))).toEqual(PLATFORMS.map(([, , f]) => f));
  });

  describe.each(PLATFORMS)('%s at %s×', (platform, scale, own) => {
    const at = { ...base, platform, scale };

    it('no distribution icon: the own tray file, packaged, unpackaged (dev) and with a staged distribution without one', () => {
      expect(trayIconPath({ ...at, packaged: true, exists: fs(`/opt/app/resources/tray/${own}`, '/opt/app/resources/icon.png') })).toBe(`/opt/app/resources/tray/${own}`);
      expect(trayIconPath({ ...at, packaged: false, exists: fs() })).toBe(`/src/build/tray/${own}`);
      expect(trayIconPath({ ...at, packaged: false, exists: fs('/src/out/distribution/resolved.json') })).toBe(`/src/build/tray/${own}`);
    });

    it('a distribution PNG: that PNG, packaged and staged', () => {
      expect(trayIconPath({ ...at, packaged: true, exists: fs('/opt/app/resources/icon.png') })).toBe('/opt/app/resources/icon.png');
      expect(trayIconPath({ ...at, packaged: false, exists: fs('/src/out/distribution/icon.png') })).toBe('/src/out/distribution/icon.png');
    });

    it('the own file is used as drawn; a distribution PNG is scaled down as before', () => {
      expect(trayIconSize(platform, `/opt/app/resources/tray/${own}`)).toBeNull();
      expect(trayIconSize(platform, `/src/build/tray/${own}`)).toBeNull();
      expect(trayIconSize(platform, '/opt/app/resources/icon.png')).toBe({ darwin: 18, win32: 32, linux: 64 }[platform as string]);
      expect(trayIconSize(platform, '/src/out/distribution/icon.png')).toBe({ darwin: 18, win32: 32, linux: 64 }[platform as string]);
    });

    it('only macOS’s own file is a template image', () => {
      expect(trayIsTemplate(platform, `/src/build/tray/${own}`)).toBe(platform === 'darwin');
      expect(trayIsTemplate(platform, '/src/out/distribution/icon.png')).toBe(false);
    });
  });

  it('the app icon PNG (Linux window icon): packaged resources/icon.png, else the staged PNG, else the app’s 256 px icon', () => {
    expect(appIconPath({ ...base, packaged: true, exists: fs() })).toBe('/opt/app/resources/icon.png');
    expect(appIconPath({ ...base, packaged: false, exists: fs('/src/out/distribution/icon.png') })).toBe('/src/out/distribution/icon.png');
    expect(appIconPath({ ...base, packaged: false, exists: fs() })).toBe('/src/build/icons/256x256.png');
  });

  it('every own tray file the app may pick is generated, and every generated one is known', () => {
    expect([...TRAY_FILES].sort()).toEqual(readdirSync(join(__dirname, '..', '..', 'build', 'tray')).filter((f) => !f.includes('@2x')).sort());
  });
});
