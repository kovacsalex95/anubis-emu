import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine } from './helpers';

test('dialogs close with Escape and give the focus back; Settings checks folders; unsaved changes ask', async () => {
  const dir = tempDir('anubis-ux-');
  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);

  // The shortcut from the terminal; Escape gives the focus back to it.
  await page.locator('.xterm').first().click();
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
  await page.keyboard.press('Control+Shift+T');
  await expect(page.getByTestId('new-session')).toBeVisible();
  await expect(page.getByTestId('ns-filter')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('new-session')).toHaveCount(0);
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();

  await page.getByTestId('open-settings').click();
  await page.getByTestId('root-input').fill(join(dir, 'no-such-folder'));
  await page.getByTestId('root-add').click();
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('set-workspaceRoots-problem')).toHaveText(`This folder does not exist: ${join(dir, 'no-such-folder')}`);
  await page.keyboard.press('Escape'); // unsaved: asks
  await expect(page.getByTestId('confirm')).toContainText('Discard changes?');
  await page.getByTestId('confirm').getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await app.close();
});

test('the command palette runs an action; right-click menus copy and close', async () => {
  const dir = tempDir('anubis-ux2-');
  const { app, page } = await launch(join(dir, 'userData'));
  await page.locator('.xterm').first().click();
  await page.keyboard.press('Control+Shift+P');
  await expect(page.getByTestId('palette')).toBeVisible();
  await page.getByTestId('palette-input').fill('new tab');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('palette')).toHaveCount(0);
  await expect(page.getByTestId('tab')).toHaveCount(2);

  // Back to the first tab's shell: print a word, select everything, copy from the right-click menu.
  await page.keyboard.press('Control+PageUp');
  await page.locator('.xterm').first().click();
  await typeLine(page, 'echo anubis-copy-check');
  await page.locator('[data-testid="tab-view"]:not(.hidden) .term-host').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Select all' }).click();
  await page.locator('[data-testid="tab-view"]:not(.hidden) .term-host').first().click({ button: 'right' });
  await page.getByTestId('ctx-copy').click();
  await expect.poll(() => page.evaluate(() => window.anubis.clipboard.read())).toContain('anubis-copy-check');

  // The pane header's menu closes the window (an idle shell: no question).
  await page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="win-tab"]').first().click({ button: 'right' });
  await page.getByTestId('ctx-close').click();
  await expect(page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="win-tab"]')).toHaveCount(0);
  await app.close();
});

test('zoom changes the terminal font size and saves it', async () => {
  const dir = tempDir('anubis-zoom-');
  const userData = join(dir, 'userData');
  const { app, page } = await launch(userData);
  await page.locator('.xterm').first().click();
  await page.keyboard.press('Control+Shift+Equal');
  await page.keyboard.press('Control+Shift+Equal');
  await expect.poll(async () => (await page.evaluate(() => window.anubis.settings.get())).terminal.fontSize).toBe(15);
  await page.keyboard.press('Control+Shift+Digit0');
  await expect.poll(async () => (await page.evaluate(() => window.anubis.settings.get())).terminal.fontSize).toBe(13);
  await app.close();
});

test('the paste shortcut pastes once', async () => {
  const dir = tempDir('anubis-paste-');
  const out = join(dir, 'pasted.txt');
  const { app, page } = await launch(join(dir, 'userData'));
  await page.locator('.xterm').first().click();
  await typeLine(page, `head -n 1 > '${out}'`);
  await page.evaluate(() => window.anubis.clipboard.write('paste-once-check'));
  await page.waitForTimeout(500);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+Shift+V');
  await page.keyboard.press('Enter');
  await expect.poll(() => (existsSync(out) ? readFileSync(out, 'utf8') : '')).toBe('paste-once-check\n');
  await app.close();
});
