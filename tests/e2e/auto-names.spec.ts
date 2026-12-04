import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine } from './helpers';

const title = (page: Page, id: string) => page.locator(`[data-testid="win-tab"][data-win-id="${id}"] .win-title`);
const term = (page: Page, id: string) => page.locator(`[data-testid="term-panel"][data-win-id="${id}"]`);

async function paneMenu(page: Page, id: string) {
  await page.locator(`[data-testid="win-tab"][data-win-id="${id}"]`).click({ button: 'right' });
  return page.getByTestId('ctx-auto-name');
}

test('shells are named after their folder and branch, follow cd, and stop after a rename until asked again', async () => {
  const dir = tempDir('anubis-auto-names-');
  const userData = join(dir, 'userData');
  const work = join(dir, 'work');
  const repo = join(work, 'demo-repo');
  const other = join(work, 'other');
  mkdirSync(repo, { recursive: true });
  mkdirSync(other, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(userData, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      // Stored before automatic names existed: `Tab 1` and `shell N` count as automatic.
      tabs: [{ id: 't-a', title: 'Tab 1', color: 'blue' }],
      windows: [
        { id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: repo },
        { id: 'w-b', tabId: 't-a', title: 'shell 2', kind: 'shell', cwd: other },
      ],
      activeTabId: 't-a',
    }),
  );
  const { app, page } = await launch(userData);

  // A shell opens in a git repo: `<repo> · <branch>`. The tab takes its first window's name (the folders differ).
  await expect(title(page, 'w-a')).toHaveText('demo-repo · main', { timeout: 10_000 });
  await expect(title(page, 'w-b')).toHaveText('other');
  const tabRow = page.locator('[data-testid="tab"][data-tab-id="t-a"] .tab-title');
  await expect(tabRow).toHaveText('demo-repo · main');

  // cd elsewhere, then a focus change: the name follows.
  await page.waitForTimeout(800);
  await term(page, 'w-a').click();
  await typeLine(page, `cd '${other}'`);
  await page.waitForTimeout(300);
  await term(page, 'w-b').click();
  await term(page, 'w-a').click();
  await expect(title(page, 'w-a')).toHaveText('other', { timeout: 3000 });
  // Both shells now share a folder: the tab is named after it.
  await expect(tabRow).toHaveText('other');

  // A rename unchecks "Automatic name" and stops updates.
  await expect(await paneMenu(page, 'w-a')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await title(page, 'w-a').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('mine');
  await page.keyboard.press('Enter');
  await expect(title(page, 'w-a')).toHaveText('mine');
  await term(page, 'w-a').click();
  await typeLine(page, `cd '${repo}'`);
  await page.waitForTimeout(300);
  await term(page, 'w-b').click();
  await term(page, 'w-a').click();
  await page.waitForTimeout(6000); // past the visible tab's re-check
  await expect(title(page, 'w-a')).toHaveText('mine');
  const box = await paneMenu(page, 'w-a');
  await expect(box).toHaveAttribute('aria-checked', 'false');

  // Checking it again names the window at once.
  await box.click();
  await expect(title(page, 'w-a')).toHaveText('demo-repo · main', { timeout: 3000 });
  await expect(await paneMenu(page, 'w-a')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // The tab: a rename stops its updates too; the checkbox in its menu brings them back.
  await tabRow.dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('my tab');
  await page.keyboard.press('Enter');
  await expect(tabRow).toHaveText('my tab');
  await page.locator('[data-testid="tab"][data-tab-id="t-a"]').hover();
  await page.locator('[data-testid="tab"][data-tab-id="t-a"] [data-testid="tab-more"]').click();
  const tabBox = page.getByTestId('tab-auto-name');
  await expect(tabBox).toHaveAttribute('aria-checked', 'false');
  await tabBox.click();
  await expect(tabRow).toHaveText('demo-repo · main', { timeout: 3000 });

  // The colours did not change on the way.
  const st = await page.evaluate(() => window.anubis.state.get());
  expect(st.tabs[0]!.color).toBe('blue');
  await app.close();
});

test('a fresh profile’s first tab is named automatically; window rows in the tree have the checkbox too', async () => {
  const dir = tempDir('anubis-auto-names-fresh-');
  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  const st0 = await page.evaluate(() => window.anubis.state.get());
  const tab = st0.tabs[0]!;
  const win = st0.windows[0]!;
  // The shell starts at home: the window and the tab are named `~`.
  await expect(page.locator(`[data-testid="tab"][data-tab-id="${tab.id}"] .tab-title`)).toHaveText('~', { timeout: 10_000 });
  await page.locator(`[data-testid="tab"][data-tab-id="${tab.id}"]`).hover();
  await page.locator(`[data-testid="tab"][data-tab-id="${tab.id}"] [data-testid="tab-more"]`).click();
  await expect(page.getByTestId('tab-auto-name')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // The window's row in the Sessions tree: unchecking keeps the name and stops updates; checking turns them back on.
  const row = page.locator(`[data-testid="session-win"][data-win-id="${win.id}"]`);
  const openRowMenu = async () => {
    await row.hover();
    await row.getByTestId('win-more').click();
    return page.getByTestId('win-auto-name');
  };
  await expect(await openRowMenu()).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('win-auto-name').click();
  await expect(await openRowMenu()).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(title(page, win.id)).toHaveText('~');
  await openRowMenu();
  await page.getByTestId('win-auto-name').click();
  await expect(await openRowMenu()).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await app.close();
});
