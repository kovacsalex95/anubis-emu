import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sessionsMenu, tempDir, typeLine, waitForFile } from './helpers';

/** The app shell's keyboard and the Sessions view. */
test('Ctrl+Shift+1/2/3 switch views, Ctrl+Shift+B collapses the sidebar, the Sessions view focuses a window', async () => {
  const dir = tempDir('anubis-app-shell-');
  const userData = join(dir, 'userData');
  const { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'sessions');

  // Views, from the terminal (the shortcuts work while a shell has focus).
  await page.locator('.xterm').first().click();
  await page.keyboard.press('Control+Shift+Digit2');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'projects');
  await expect(page.getByTestId('view-projects')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+Shift+Digit3');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'jira');
  await page.keyboard.press('Control+Shift+Digit1');
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'sessions');

  // Ctrl+Shift+B collapses and reopens; clicking the open view's icon collapses too.
  await page.keyboard.press('Control+Shift+B');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+B');
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await page.getByTestId('view-sessions').click();
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.getByTestId('view-sessions').click();
  await expect(page.getByTestId('sidebar')).toBeVisible();

  // Two tabs; focus the first tab's window from the list.
  await sessionsMenu(page, 'new-tab');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await sessionsMenu(page, 'new-shell');
  await expect(page.getByTestId('session-win')).toHaveCount(2);
  const first = page.getByTestId('session-win').first();
  const firstId = await first.getAttribute('data-win-id');
  await first.click();
  await expect(page.locator(`[data-testid="tab-view"]:not(.hidden) [data-testid="term-panel"][data-win-id="${firstId}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="win-tab"][data-win-id="${firstId}"]`)).toHaveClass(/focused/);
  await expect(first).toHaveClass(/row-sel/);
  // The terminal has the keyboard: typing goes to its shell.
  await expect(page.locator(`[data-testid="term-panel"][data-win-id="${firstId}"] textarea`)).toBeFocused();

  // The view and the sidebar state are saved in settings.ui.
  await page.keyboard.press('Control+Shift+Digit3');
  await page.waitForTimeout(700);
  await app.close();
  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.settings.ui).toMatchObject({ view: 'jira', sidebarOpen: true, sidebarWidth: 280 });
});

test('app shortcuts never reach the shell; plain Ctrl keys do', async () => {
  const dir = tempDir('anubis-keys-');
  const { app, page } = await launch(join(dir, 'userData'));
  const out = join(dir, 'keys.txt');
  await page.locator('.xterm').first().click();
  await typeLine(page, `cat -v > '${out}'`);
  await page.waitForTimeout(300);
  for (const k of ['Control+Shift+Digit3', 'Control+Shift+Digit1', 'Control+Shift+B', 'Control+Shift+B', 'Control+PageDown']) {
    await page.keyboard.press(k);
  }
  await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'sessions');
  await page.locator('.xterm').first().click();
  await page.keyboard.press('Control+b'); // the shell's: tmux prefix, readline back-char
  await typeLine(page, 'END');
  await page.keyboard.press('Control+d');
  expect(await waitForFile(out, 10_000, (s) => s.includes('END'))).toBe('^BEND\n');
  await app.close();
});
