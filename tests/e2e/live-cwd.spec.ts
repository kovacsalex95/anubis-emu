import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, sessionsMenu, pickHere } from './helpers';

/** Types `pwd` into the window's shell and returns what it printed. */
async function pwdOf(page: Page, winId: string, out: string): Promise<string> {
  await page.locator(`[data-testid="term-panel"][data-win-id="${winId}"]`).click();
  await typeLine(page, `pwd > ${out}`);
  return (await waitForFile(out)).trim();
}

test('split, the Shell button and New tab open where the shell is now, not where it started', async () => {
  const dir = tempDir('anubis-live-cwd-');
  const userData = join(dir, 'userData');
  const work = join(dir, 'work');
  const sub = join(work, 'sub folder');
  mkdirSync(sub, { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: work }],
      activeTabId: 't-a',
    }),
  );
  const { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.waitForTimeout(1200);

  // cd in the first window, then split right with the shortcut.
  await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();
  await typeLine(page, `cd '${sub}'`);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+Shift+E');
  await pickHere(page);
  await expect(page.getByTestId('win-tab')).toHaveCount(2);
  await page.waitForTimeout(1200);
  let st = await page.evaluate(() => window.anubis.state.get());
  const split = st.windows.find((w) => w.id !== 'w-a')!;
  expect(split.cwd).toBe(sub);
  expect(await pwdOf(page, split.id, join(dir, 'pwd-split.txt'))).toBe(sub);
  // Main stored the first window's live folder too, so a restart reopens it there.
  expect(st.windows.find((w) => w.id === 'w-a')!.cwd).toBe(sub);

  // The Shell button, from the first window after another cd.
  await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();
  await typeLine(page, `cd '${work}'`);
  await page.waitForTimeout(300);
  await sessionsMenu(page, 'tab-new-shell');
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  await page.waitForTimeout(1200);
  st = await page.evaluate(() => window.anubis.state.get());
  const shell = st.windows.find((w) => w.id !== 'w-a' && w.id !== split.id)!;
  expect(await pwdOf(page, shell.id, join(dir, 'pwd-shell.txt'))).toBe(work);

  // New tab, from the split window (still in the subfolder).
  await page.locator(`[data-testid="term-panel"][data-win-id="${split.id}"]`).click();
  await sessionsMenu(page, 'new-tab');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await page.waitForTimeout(1200);
  st = await page.evaluate(() => window.anubis.state.get());
  const inNewTab = st.windows.find((w) => w.tabId !== 't-a')!;
  expect(inNewTab.cwd).toBe(sub);
  expect(await pwdOf(page, inNewTab.id, join(dir, 'pwd-tab.txt'))).toBe(sub);

  // A folder outside home and the work folders is not followed: the stored folder is used.
  await page.locator(`[data-testid="term-panel"][data-win-id="${inNewTab.id}"]`).click();
  await typeLine(page, 'cd /');
  await page.waitForTimeout(300);
  expect(await page.evaluate((id) => window.anubis.windows.liveCwd(id), inNewTab.id)).toBe(sub);

  await app.close();
  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8')) as { windows: { id: string; cwd: string }[] };
  expect(saved.windows.find((w) => w.id === split.id)!.cwd).toBe(sub);
});

test('the pane header follows cd, even for a renamed shell; cd / is shown, but new shells open in the stored folder', async () => {
  const dir = tempDir('anubis-live-head-');
  const userData = join(dir, 'userData');
  const work = join(dir, 'work');
  const sub = join(work, 'sub');
  mkdirSync(sub, { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      // A name the user chose: the automatic re-check never looks at this shell.
      windows: [{ id: 'w-a', tabId: 't-a', title: 'mine', titleAuto: false, kind: 'shell', cwd: work }],
      activeTabId: 't-a',
    }),
  );
  const { app, page } = await launch(userData);
  try {
    const head = page.locator('[data-testid="win-tab"][data-win-id="w-a"]');
    await expect(head.getByTestId('pane-cwd')).toHaveText(work);
    await page.waitForTimeout(1200);
    await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();

    // No click, no split: the header follows within a few seconds.
    await typeLine(page, `cd '${sub}'`);
    await expect(head.getByTestId('pane-cwd')).toHaveText(sub, { timeout: 6000 });
    await expect(head.locator('.win-title')).toHaveText('mine');
    await expect.poll(async () => (await page.evaluate(() => window.anubis.state.get())).windows[0]!.cwd).toBe(sub);

    // `cd /`: the header shows where the shell is; the stored folder (where new shells open) stays.
    await typeLine(page, 'cd /');
    await expect(head.getByTestId('pane-cwd')).toHaveText('/', { timeout: 6000 });
    expect((await page.evaluate(() => window.anubis.state.get())).windows[0]!.cwd).toBe(sub);
    await page.keyboard.press('Control+Shift+E');
    await pickHere(page);
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    const st = await page.evaluate(() => window.anubis.state.get());
    const split = st.windows.find((w) => w.id !== 'w-a')!;
    expect(split.cwd).toBe(sub);
    await page.waitForTimeout(1200);
    expect(await pwdOf(page, split.id, join(dir, 'pwd-split.txt'))).toBe(sub);
  } finally {
    await app.close();
  }
});
