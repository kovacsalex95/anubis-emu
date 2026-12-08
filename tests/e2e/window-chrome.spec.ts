import { expect, test, type ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, openSettings, ROOT, tempDir } from './helpers';

/**
 * The window's own title bar (decisions.md "The window's own title bar") and "Close hides, Quit quits". These run on
 * Linux, where the bar draws its own window buttons. `ANUBIS_TRAY` decides whether there is a tray (unpackaged only).
 */

const win = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    return { visible: w.isVisible(), minimized: w.isMinimized(), maximized: w.isMaximized() };
  });

/** A second start of the app on the same profile: it finds the first one running, shows it, and exits. */
async function secondStart(userData: string, env: Record<string, string>): Promise<number | null> {
  const electronBin = (await import('electron')).default as unknown as string;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) clean[k] = v;
  const child = spawn(electronBin, [join(ROOT, 'out/main/index.js')], { cwd: ROOT, env: { ...clean, ANUBIS_USER_DATA: userData, ...env }, stdio: 'ignore' });
  return new Promise((resolve) => child.on('exit', (code) => resolve(code)));
}

test('frameless by default: the bar has the menu and window buttons, Settings left the activity bar', async () => {
  const dir = tempDir('anubis-chrome-');
  const { app, page } = await launch(join(dir, 'userData'), { ANUBIS_TRAY: 'none' });
  const bar = page.getByTestId('ws-bar');
  await expect(bar).toHaveAttribute('data-chrome', 'custom');
  await expect(bar).toHaveClass(/\bdrag\b/);
  await expect(bar.getByTestId('app-menu')).toBeVisible();
  for (const b of ['win-minimize', 'win-maximize', 'win-close']) await expect(bar.getByTestId(b)).toBeVisible();
  await expect(page.getByTestId('open-settings')).toHaveCount(0);
  // The empty part moves the window; tabs and buttons do not, so they click and drag-reorder as before.
  const region = (testId: string) => page.getByTestId(testId).first().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') || getComputedStyle(el).getPropertyValue('app-region'));
  expect(await region('title-drag')).toBe('drag');
  expect(await region('ws-tab')).toBe('no-drag');
  expect(await region('win-close')).toBe('no-drag');
  expect(await region('app-menu')).toBe('no-drag');

  // Maximize and restore through the button; its label follows.
  await bar.getByTestId('win-maximize').click();
  await expect.poll(async () => (await win(app)).maximized).toBe(true);
  await expect(bar.getByTestId('win-maximize')).toHaveAttribute('aria-label', 'Restore');
  await bar.getByTestId('win-maximize').click();
  await expect.poll(async () => (await win(app)).maximized).toBe(false);
  await expect(bar.getByTestId('win-maximize')).toHaveAttribute('aria-label', 'Maximize');

  // Minimize.
  await bar.getByTestId('win-minimize').click();
  await expect.poll(async () => (await win(app)).minimized).toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());
  await app.close();
});

test('close hides to the tray; a second start shows the window again', async () => {
  const dir = tempDir('anubis-chrome-tray-');
  const userData = join(dir, 'userData');
  const { app, page } = await launch(userData, { ANUBIS_TRAY: 'yes' });
  await page.getByTestId('win-close').click();
  await expect.poll(async () => (await win(app)).visible).toBe(false);
  // Still running, never asked: the shells live on.
  expect(app.windows()).toHaveLength(1);
  expect(await secondStart(userData, { ANUBIS_TRAY: 'yes' })).toBe(0);
  await expect.poll(async () => (await win(app)).visible).toBe(true);
  await app.close();
});

test('with no tray, close minimizes; a second start brings the window back', async () => {
  const dir = tempDir('anubis-chrome-notray-');
  const userData = join(dir, 'userData');
  const { app, page } = await launch(userData, { ANUBIS_TRAY: 'none' });
  await page.getByTestId('win-close').click();
  // Minimized, not hidden (Linux reports a minimized window as not visible, so only `minimized` tells them apart).
  await expect.poll(async () => (await win(app)).minimized).toBe(true);
  expect(await secondStart(userData, { ANUBIS_TRAY: 'none' })).toBe(0);
  await expect.poll(async () => (await win(app)).minimized).toBe(false);
  await app.close();
});

test('Settings opens from the menu and with Ctrl+,; the palette offers Quit application', async () => {
  const dir = tempDir('anubis-chrome-settings-');
  const { app, page } = await launch(join(dir, 'userData'), { ANUBIS_TRAY: 'none' });
  await openSettings(page);
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);

  // From a focused terminal too: the shortcut never reaches the shell.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.keyboard.press('Escape');

  // The menu's keyboard: ArrowDown opens it on Settings…, Escape closes it.
  await page.getByTestId('app-menu').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('menu-settings')).toBeFocused();
  await expect(page.getByTestId('menu-settings')).toContainText('Ctrl+,');
  await expect(page.getByTestId('menu-quit')).toHaveText('Quit application');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('app-menu-menu')).toHaveCount(0);

  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('quit app');
  await expect(page.getByTestId('palette-item').first()).toContainText('Quit application');
  await page.keyboard.press('Escape');
  await app.close();
});

test('Quit application asks while a session is busy, and quits when told to', async () => {
  const dir = tempDir('anubis-chrome-quit-');
  const dev = join(dir, 'dev');
  const bin = join(dir, 'bin');
  const run = join(dir, 'run');
  const userData = join(dir, 'userData');
  for (const d of [dev, bin, run, userData]) mkdirSync(d, { recursive: true });
  // A fake `claude`: launched, it records its pid and sleeps; `claude agents --json` reports that pid as busy.
  const fake = join(bin, 'claude');
  writeFileSync(
    fake,
    `#!/bin/sh
if [ "$1" = "agents" ]; then
  if [ -f '${run}/pid' ]; then printf '[{"pid":%s,"sessionId":"11111111-2222-4333-8444-555555555555","status":"busy"}]' "$(cat '${run}/pid')"; else echo '[]'; fi
  exit 0
fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
echo $$ > '${run}/pid'
exec sleep 600
`,
  );
  chmodSync(fake, 0o755);
  writeFileSync(join(userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [dev], autoEnter: true } }));
  // HOME is the work folder, so the first shell opens there and a launch in it is allowed.
  const { app, page } = await launch(userData, { ANUBIS_TRAY: 'none', HOME: dev, PATH: `${bin}:${process.env.PATH ?? ''}` });
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
    const first = await page.evaluate(async () => (await window.anubis.state.get()).windows[0]!);
    const winId = first.id;
    const res = await page.evaluate(([id, cwd]) => window.anubis.launch(id!, { cwd: cwd!, name: 'busy one' }), [winId, first.cwd]);
    expect(res).toMatchObject({ ok: true });
    await expect.poll(() => page.evaluate(async (id) => (await window.anubis.status.get())[id]?.status, winId), { timeout: 20_000 }).toBe('busy');

    // The question is a native message box: answer it from main, Cancel first.
    await app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { asked: string[]; answer: number };
      g.asked = [];
      g.answer = 0;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { message: string };
        g.asked.push(opts.message);
        return { response: g.answer, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    });
    await page.getByTestId('app-menu').click();
    await page.getByTestId('menu-quit').click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual(['A session is still working or waiting for you.']);
    expect((await win(app)).visible).toBe(true); // cancelled: still running

    // Closing the window never asks.
    await page.getByTestId('win-close').click();
    await expect.poll(async () => (await win(app)).minimized).toBe(true);
    expect(await app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked.length)).toBe(1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());

    // Quit, answered Quit: the app ends.
    await app.evaluate(() => {
      (globalThis as unknown as { answer: number }).answer = 1;
    });
    const exited = new Promise((resolve) => app.process().once('exit', resolve));
    await page.getByTestId('app-menu').click();
    await page.getByTestId('menu-quit').click();
    await exited;
  } finally {
    try {
      process.kill(Number(readFileSync(join(run, 'pid'), 'utf8').trim()));
    } catch {
      // never started, or already ended
    }
    if (app.process().exitCode === null) await app.close().catch(() => undefined);
  }
});

test('the system frame, after a restart: a framed window whose bar has only the menu', async () => {
  const dir = tempDir('anubis-chrome-system-');
  const userData = join(dir, 'userData');
  const first = await launch(userData, { ANUBIS_TRAY: 'none' });
  await openSettings(first.page);
  await expect(first.page.getByTestId('set-system-frame')).not.toBeChecked();
  await expect(first.page.getByTestId('settings')).toContainText('takes effect after a restart');
  await first.page.getByTestId('set-system-frame').check();
  await first.page.getByTestId('settings-save').click();
  await expect(first.page.getByTestId('settings')).toHaveCount(0);
  // Not before the restart: the frame is fixed when the window is made.
  await expect(first.page.getByTestId('ws-bar')).toHaveAttribute('data-chrome', 'custom');
  await first.app.close();
  expect(JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8')).settings.ui.systemFrame).toBe(true);

  const { app, page } = await launch(userData, { ANUBIS_TRAY: 'none' });
  const bar = page.getByTestId('ws-bar');
  await expect(bar).toHaveAttribute('data-chrome', 'system');
  await expect(bar).not.toHaveClass(/\bdrag\b/);
  await expect(bar.getByTestId('app-menu')).toBeVisible();
  await expect(bar.locator('[data-testid^=win-]')).toHaveCount(0);
  // The system's close button behaves like the app's: no tray here, so it minimizes.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(async () => (await win(app)).minimized).toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());
  await app.close();
});
