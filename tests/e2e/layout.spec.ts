import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, sessionsMenu } from './helpers';

test('three windows in two tabs come back after a restart', async () => {
  const dir = tempDir('anubis-layout-');
  const userData = join(dir, 'userData');

  let { app, page } = await launch(userData);
  await expect(page.getByTestId('tab')).toHaveCount(1);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await sessionsMenu(page, 'tab-new-shell');
  await expect(page.getByTestId('win-tab')).toHaveCount(2);
  // New tab opens with a shell of its own.
  await sessionsMenu(page, 'new-tab');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(page.getByTestId('win-tab')).toHaveCount(3);

  // Rename the third window.
  const third = page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="win-tab"]');
  await third.locator('.win-title').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('renamed · 3');
  await page.keyboard.press('Enter');
  await expect(third.locator('.win-title')).toHaveText('renamed · 3');

  // The shell in the new window works.
  await page.waitForTimeout(1200);
  await page.locator('[data-testid="tab-view"]:not(.hidden) .xterm').click();
  const marker = join(dir, 'layout.txt');
  await typeLine(page, `echo alive > ${marker}`);
  expect((await waitForFile(marker)).trim()).toBe('alive');

  await page.waitForTimeout(700); // debounce
  await app.close();

  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.tabs).toHaveLength(2);
  expect(saved.windows).toHaveLength(3);
  expect(saved.tabs.every((t: { layout?: unknown }) => t.layout)).toBe(true);

  ({ app, page } = await launch(userData));
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  await expect(page.locator('.win-title', { hasText: 'renamed · 3' })).toHaveCount(1);
  // The restored windows get fresh shells.
  await page.waitForTimeout(1200);
  await page.locator('[data-testid="tab-view"]:not(.hidden) .xterm').first().click();
  const marker2 = join(dir, 'c1b.txt');
  await typeLine(page, `echo back > ${marker2}`);
  expect((await waitForFile(marker2)).trim()).toBe('back');
  await app.close();
});

test('IPC refuses an unknown window id and bad arguments', async () => {
  const dir = tempDir('anubis-layout-ipc-');
  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  const results = await page.evaluate(async () => {
    const c = window.anubis;
    const outcome = async (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => String(e));
    return {
      unknownInput: await outcome(c.pty.input('w-doesnotexist', 'echo hi\r')),
      unknownOpen: await outcome(c.pty.open('w-doesnotexist', 80, 24)),
      badId: await outcome(c.pty.input('../../etc', 'x')),
      badResize: await outcome(c.pty.resize('w-x', -1, 'a' as unknown as number)),
      tooBig: await outcome(c.pty.input('w-x', 'x'.repeat(70_000))),
      badSave: await outcome(c.state.save({ tabs: 'nope' } as never)),
      badUrl: await outcome(c.openExternal('file:///etc/passwd')),
    };
  });
  expect(results.unknownInput).toContain('refused: state');
  expect(results.unknownOpen).toContain('refused: state');
  expect(results.badId).toContain('refused: arguments');
  expect(results.badResize).toContain('refused: arguments');
  expect(results.tooBig).toContain('refused: arguments');
  expect(results.badSave).toContain('refused: arguments');
  expect(results.badUrl).toContain('refused: arguments');
  await app.close();
});

test('the workspace bar spans the window; activity bar, sidebar and main sit below it', async () => {
  const userData = join(tempDir('anubis-wsbar-'), 'userData');
  const { app, page } = await launch(userData);
  try {
    const bar = page.getByTestId('ws-bar');
    await expect(bar).toBeVisible();
    const check = async (withSidebar: boolean) => {
      const width = await page.evaluate(() => window.innerWidth);
      const b = (await bar.boundingBox())!;
      expect(b.x).toBe(0);
      expect(Math.round(b.width)).toBe(width);
      const below = ['.activity', '[data-testid="main"]', ...(withSidebar ? ['.sidebar'] : [])];
      for (const sel of below) expect((await page.locator(sel).boundingBox())!.y, sel).toBeGreaterThanOrEqual(b.y + b.height - 0.5);
      // The toolbar is still at the top of main, under the bar.
      expect((await page.locator('[data-testid="main"]').boundingBox())!.x).toBeGreaterThan(0);
    };
    await check(true);
    // With the sidebar closed, only the columns change.
    await page.keyboard.press('Control+Shift+B');
    await expect(page.locator('.sidebar')).toHaveCount(0);
    await check(false);
    await page.keyboard.press('Control+Shift+B');
    await expect(page.locator('.sidebar')).toHaveCount(1);
  } finally {
    await app.close();
  }
});
