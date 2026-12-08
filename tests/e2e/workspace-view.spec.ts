import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile } from './helpers';

/**
 * The Workspace view (decisions.md "The Workspace view"): Ctrl+Shift+4 shows the shown workspace's name and its
 * folders. Add (typed, Browse with the dialog stubbed, a refused folder, "Add as a work folder"), the right-click menu
 * (Remove keeps the tabs, Open a shell here starts a shell in that folder, Copy path), the keyboard (arrows, Delete
 * asks, Shift+F10), the missing mark, a workspace switch and a restart.
 */

const visibleTab = (page: Page) => page.locator('[data-testid="tab-view"]:not(.hidden)');
const panel = (page: Page) => page.getByTestId('workspace-panel');
const rows = (page: Page) => panel(page).getByTestId('wsv-dir');
const row = (page: Page, path: string) => panel(page).locator(`[data-testid="wsv-dir"][data-path="${path}"]`);
const paths = (page: Page) => rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-path')));

/** Every tab main knows (the Sessions rows are not drawn while this view is shown). */
async function tabCount(page: Page): Promise<number> {
  return page.evaluate(async () => (await window.anubis.state.get()).tabs.length);
}

async function shownDirs(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const st = await window.anubis.state.get();
    return st.workspaces.find((w) => w.id === st.activeWorkspaceId)!.items.dirs;
  });
}

/** Replaces one IPC handler in main for this run (the real one checks the sender; a stub needs no check). */
async function stubIpc(app: ElectronApplication, channel: string, value: unknown): Promise<void> {
  await app.evaluate(({ ipcMain }, { channel, value }) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => value);
  }, { channel, value });
}

function seedProfile() {
  const dir = tempDir('anubis-ws-view-');
  const dev = join(dir, 'dev');
  const app1 = join(dev, 'app');
  const app2 = join(dev, 'api');
  const gone = join(dev, 'gone');
  const other = join(dir, 'other');
  const userData = join(dir, 'userData');
  for (const d of [app1, app2, gone, other, userData]) mkdirSync(d, { recursive: true });
  writeFileSync(join(userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [dev], autoEnter: false } }));
  return { dir, dev, app1, app2, gone, other, userData };
}

test('workspace view: folders added, refused, removed, opened in a shell; follows the workspace; kept after a restart', async () => {
  const { dir, app1, app2, gone, other, userData } = seedProfile();
  let { app, page } = await launch(userData);
  try {
    await expect(page.getByTestId('tab')).toHaveCount(1);
    await page.waitForTimeout(700); // the first tab reaches main with the debounced save
    const tabsAtStart = await tabCount(page);
    expect(tabsAtStart).toBe(1);

    // Ctrl+Shift+4 shows the view: the workspace's name and colour, and the empty state.
    await page.keyboard.press('Control+Shift+Digit4');
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'workspace');
    await expect(page.getByTestId('view-workspace')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page).getByTestId('wsv-name')).toHaveText('Main');
    await expect(panel(page).getByTestId('wsv-empty')).toBeVisible();

    // Add, typed: a refused folder shows main's reason under the field.
    await panel(page).getByTestId('wsv-empty-add').click();
    const input = panel(page).getByTestId('wsv-dir-input');
    const error = panel(page).getByTestId('wsv-dir-error');
    await expect(input).toBeFocused();
    await input.fill(join(dir, 'nowhere'));
    await input.press('Enter');
    await expect(error).toContainText('does not exist');
    await expect(panel(page).getByTestId('wsv-dir-error-add-root')).toHaveCount(0);
    await input.fill(`${app1}/`);
    await input.press('Enter');
    await expect(row(page, app1)).toBeVisible();
    await expect(panel(page).getByTestId('wsv-add-field')).toHaveCount(0);

    // Add with Browse (the dialog stubbed): it fills the field; Add stores it, after the first (stored order).
    await panel(page).getByTestId('wsv-add').click();
    await stubIpc(app, 'dialog:pickFolder', { path: app2 });
    await panel(page).getByTestId('wsv-dir-browse').click();
    await expect(input).toHaveValue(app2);
    await panel(page).getByTestId('wsv-dir-add').click();
    await expect.poll(() => paths(page)).toEqual([app1, app2]);

    // Outside every work folder: "Add as a work folder and continue".
    await panel(page).getByTestId('wsv-add').click();
    await input.fill(other);
    await input.press('Enter');
    await expect(error).toContainText('Not under a work folder');
    await panel(page).getByTestId('wsv-dir-error-add-root').click();
    await expect.poll(() => paths(page)).toEqual([app1, app2, other]);
    expect((await page.evaluate(() => window.anubis.settings.get())).workspaceRoots).toContain(other);
    expect(await shownDirs(page)).toEqual([app1, app2, other]);

    // Escape closes a half-typed Add.
    await panel(page).getByTestId('wsv-add').click();
    await input.fill('~/x');
    await input.press('Escape');
    await expect(panel(page).getByTestId('wsv-add-field')).toHaveCount(0);

    // The view follows the items as they change elsewhere (the items dialog).
    await page.locator('[data-testid="ws-tab"][aria-selected="true"]').click({ button: 'right' });
    await page.getByTestId('ws-items').click();
    const dlg = page.getByTestId('workspace-items');
    await dlg.getByTestId('wi-dir-input').fill(gone);
    await dlg.getByTestId('wi-dir-add').click();
    await expect(dlg.locator(`[data-testid="wi-dir"][data-path="${gone}"]`)).toBeVisible();
    await dlg.getByTestId('wi-done').click();
    await expect.poll(() => paths(page)).toEqual([app1, app2, other, gone]);

    // A folder that no longer exists shows "missing" (checked again when the window gets the focus back).
    await expect(row(page, gone).getByTestId('wsv-missing')).toHaveCount(0);
    rmdirSync(gone);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(row(page, gone).getByTestId('wsv-missing')).toHaveText('missing');
    await expect(row(page, app1).getByTestId('wsv-missing')).toHaveCount(0);
    // Its menu cannot open a shell there, but it can still be removed.
    await row(page, gone).click({ button: 'right' });
    await expect(page.getByTestId('wsv-open-shell')).toBeDisabled();
    await page.getByTestId('wsv-remove').click();
    // The menu's Remove asks first, like Delete.
    await expect(page.getByTestId('confirm')).toContainText(gone);
    await page.getByTestId('confirm').getByRole('button', { name: 'Remove' }).click();
    await expect.poll(() => paths(page)).toEqual([app1, app2, other]);

    // The keyboard: arrows move, Shift+F10 opens the row's menu, Delete asks first.
    await row(page, app1).click();
    await expect(row(page, app1)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, app2)).toBeFocused();
    await page.keyboard.press('End');
    await expect(row(page, other)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(row(page, app1)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+F10');
    await expect(page.getByTestId('wsv-copy-path')).toBeVisible();
    await page.getByTestId('wsv-copy-path').click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(app2);
    await row(page, other).focus();
    await page.keyboard.press('Delete');
    const confirm = page.getByTestId('confirm');
    await expect(confirm).toContainText(other);
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    expect(await paths(page)).toEqual([app1, app2, other]);
    await row(page, other).focus();
    await page.keyboard.press('Delete');
    await confirm.getByRole('button', { name: 'Remove' }).click();
    await expect.poll(() => paths(page)).toEqual([app1, app2]);
    expect(await shownDirs(page)).toEqual([app1, app2]);

    // Removing never closes a tab.
    expect(await tabCount(page)).toBe(tabsAtStart);

    // Open a shell here: a new tab whose shell starts in that folder.
    await row(page, app2).click({ button: 'right' });
    await page.getByTestId('wsv-open-shell').click();
    await expect.poll(() => tabCount(page)).toBe(tabsAtStart + 1);
    await page.waitForTimeout(1200);
    await visibleTab(page).locator('.xterm').click();
    const marker = join(dir, 'pwd.txt');
    await typeLine(page, `pwd > ${marker}`);
    expect((await waitForFile(marker, 10_000, (s) => s.trim().length > 0)).trim()).toBe(app2);

    // Removing the folder a shell runs in keeps the tab and the shell.
    await row(page, app2).click({ button: 'right' });
    await page.getByTestId('wsv-remove').click();
    await page.getByTestId('confirm').getByRole('button', { name: 'Remove' }).click();
    await expect.poll(() => paths(page)).toEqual([app1]);
    await expect.poll(() => tabCount(page)).toBe(tabsAtStart + 1);
    await expect(visibleTab(page).locator('.xterm')).toBeVisible();

    // Another workspace shows its own (empty) list; switching back shows this one's.
    await page.getByTestId('ws-add').click();
    await expect(panel(page).getByTestId('wsv-name')).toHaveText(/^Workspace \d+$/);
    await expect(panel(page).getByTestId('wsv-empty')).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
    await page.getByTestId('ws-tab').first().click();
    await expect(panel(page).getByTestId('wsv-name')).toHaveText(/^(Main|app)$/);
    await expect.poll(() => paths(page)).toEqual([app1]);
    await page.waitForTimeout(700); // the layout save is debounced
  } finally {
    await app.close();
  }

  // A restart keeps the folders and the view.
  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.workspaces[0].items.dirs).toEqual([app1]);
  ({ app, page } = await launch(userData));
  try {
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-view', 'workspace');
    await expect.poll(() => paths(page)).toEqual([app1]);
  } finally {
    await app.close();
  }
});
