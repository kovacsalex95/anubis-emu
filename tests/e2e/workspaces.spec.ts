import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sessionsMenu, tempDir, typeLine, waitForFile, pickHere } from './helpers';

const visibleTab = (page: Page) => page.locator('[data-testid="tab-view"]:not(.hidden)');
const wsTab = (page: Page, title: string) => page.getByTestId('ws-tab').filter({ hasText: title });
const activeWs = (page: Page) => page.locator('[data-testid="ws-tab"][aria-selected="true"] [data-testid="ws-title"]');
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(700); // the layout save is debounced
}

test('an older profile opens as one workspace, "Main", with nothing lost', async () => {
  const dir = tempDir('anubis-ws-old-');
  const userData = join(dir, 'userData');
  mkdirSync(userData, { recursive: true });
  const old = {
    version: 1,
    tabs: [
      { id: 't-one', title: 'First', color: 'blue' },
      { id: 't-two', title: 'Second', color: 'teal' },
    ],
    windows: [
      { id: 'w-a', tabId: 't-one', title: 'alpha', kind: 'shell', cwd: dir },
      { id: 'w-b', tabId: 't-two', title: 'beta', kind: 'shell', cwd: dir },
      { id: 'w-c', tabId: 't-two', title: 'gamma', kind: 'shell', cwd: dir, color: 'green' },
    ],
    activeTabId: 't-two',
    settings: { workspaceRoots: [dir], autoEnter: false },
    handledLaunchFiles: [join(dir, 'docs', 'a.launch.json')],
    secrets: { jiraToken: 'not-a-real-ciphertext' },
  };
  writeFileSync(join(userData, 'state.json'), JSON.stringify(old));

  const { app, page } = await launch(userData);
  await expect(page.getByTestId('ws-tab')).toHaveCount(1);
  await expect(activeWs(page)).toHaveText('Main');
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', 't-two');
  await settle(page);
  await app.close();

  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.workspaces).toHaveLength(1);
  expect(saved.workspaces[0]).toMatchObject({ title: 'Main', activeTabId: 't-two' });
  expect(saved.tabs.map((t: { id: string; workspaceId: string }) => [t.id, t.workspaceId])).toEqual([
    ['t-one', saved.workspaces[0].id],
    ['t-two', saved.workspaces[0].id],
  ]);
  expect(saved.windows.map((w: { id: string; title: string }) => `${w.id}:${w.title}`)).toEqual(['w-a:alpha', 'w-b:beta', 'w-c:gamma']);
  expect(saved.handledLaunchFiles).toEqual(old.handledLaunchFiles);
  expect(saved.secrets).toEqual(old.secrets);
  expect(saved.settings.autoEnter).toBe(false);
});

test('workspaces: switch, keep shells running, keep the selected tab, move a tab, restore after a restart', async () => {
  const dir = tempDir('anubis-ws-');
  const userData = join(dir, 'userData');
  let { app, page } = await launch(userData);

  // A fresh profile: one workspace with one tab and a shell. Give it a second tab.
  await expect(page.getByTestId('ws-tab')).toHaveCount(1);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  const mainName = (await activeWs(page).textContent()) ?? '';
  await sessionsMenu(page, 'new-tab'); // a new tab opens with a shell
  await expect(page.getByTestId('tab')).toHaveCount(2);
  const tabIds = await page.getByTestId('tab').evaluateAll((els) => els.map((e) => e.getAttribute('data-tab-id')!));

  // A slow job in the first tab's shell, then select that tab.
  // The first tab's name is automatic (its folder), so find it by id.
  await page.locator(`[data-testid="tab"][data-tab-id="${tabIds[0]}"]`).click();
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[0]!);
  await page.waitForTimeout(1200);
  await visibleTab(page).locator('.xterm').click();
  const marker = join(dir, 'slow.txt');
  await typeLine(page, `sleep 3; echo finished > ${marker}`);

  // A second workspace: new, empty, automatic name; the Sessions tree shows none of Main's tabs.
  await page.getByTestId('ws-add').click();
  await expect(page.getByTestId('ws-tab')).toHaveCount(2);
  await expect(activeWs(page)).toHaveText('Workspace 1');
  await expect(page.getByTestId('ws-empty')).toBeVisible();
  await expect(page.getByTestId('tab')).toHaveCount(0);
  await page.getByTestId('ws-empty-shell').click();
  await pickHere(page);
  await expect(page.getByTestId('tab')).toHaveCount(1);
  // Main accepted the window (it knows the new workspace already): every workspace's panes stay mounted.
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  const otherTab = await page.getByTestId('tab').first().getAttribute('data-tab-id');
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', otherTab!);

  // The job in the hidden workspace finishes while this one is shown.
  expect(existsSync(marker)).toBe(false);
  expect((await waitForFile(marker, 15_000)).trim()).toBe('finished');
  await expect(activeWs(page)).toHaveText('Workspace 1');

  // Back to Main: the tab selected there is shown again; then the shortcut goes to the next workspace.
  await wsTab(page, mainName).click();
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[0]!);
  await page.keyboard.press('Control+Shift+PageDown');
  await expect(activeWs(page)).toHaveText('Workspace 1');
  await page.keyboard.press('Control+Shift+F1');
  await expect(activeWs(page)).toHaveText(mainName);

  // Rename the second workspace; "Automatic name" brings the automatic one back.
  await wsTab(page, 'Workspace 1').click({ button: 'right' });
  await page.getByTestId('ws-rename').click();
  await page.getByTestId('ws-edit').fill('Example project');
  await page.keyboard.press('Enter');
  await expect(wsTab(page, 'Example project')).toHaveCount(1);
  await wsTab(page, 'Example project').click({ button: 'right' });
  await expect(page.getByTestId('ws-auto')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('ws-auto').click();
  await expect(wsTab(page, 'Workspace 1')).toHaveCount(1);
  await wsTab(page, 'Workspace 1').click({ button: 'right' });
  await page.getByTestId('ws-rename').click();
  await page.getByTestId('ws-edit').fill('Example project');
  await page.keyboard.press('Enter');

  // Move Main's second tab to the other workspace (its shell goes with it).
  await expect(activeWs(page)).toHaveText(mainName);
  const second = page.locator(`[data-testid="tab"][data-tab-id="${tabIds[1]}"]`);
  await second.hover();
  await second.getByTestId('tab-more').click();
  await page.getByTestId('move-to-workspace').click();
  await page.getByTestId('move-to-workspace-item').filter({ hasText: 'Example project' }).click();
  await expect(page.getByTestId('tab')).toHaveCount(1);
  await expect(activeWs(page)).toHaveText(mainName);
  await wsTab(page, 'Example project').click();
  await expect(page.getByTestId('tab')).toHaveCount(2);
  // Select the moved tab here, then go back to Main, so each workspace has its own selected tab.
  await page.locator(`[data-testid="tab"][data-tab-id="${tabIds[1]}"]`).click();
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[1]!);
  await wsTab(page, mainName).click();
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[0]!);

  await settle(page);
  await app.close();

  ({ app, page } = await launch(userData));
  await expect(page.getByTestId('ws-tab')).toHaveCount(2);
  await expect(activeWs(page)).toHaveText(mainName);
  await expect(page.getByTestId('tab')).toHaveCount(1);
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[0]!);
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  await wsTab(page, 'Example project').click();
  await expect(page.getByTestId('tab')).toHaveCount(2);
  await expect(visibleTab(page)).toHaveAttribute('data-tab-id', tabIds[1]!);

  // The moved tab's restored shell works.
  await page.waitForTimeout(1200);
  await visibleTab(page).locator('.xterm').first().click();
  const marker2 = join(dir, 'moved.txt');
  await typeLine(page, `echo moved > ${marker2}`);
  expect((await waitForFile(marker2)).trim()).toBe('moved');

  // Deleting a workspace asks first, then ends its windows; the last one cannot be deleted.
  await wsTab(page, 'Example project').click({ button: 'right' });
  await page.getByTestId('ws-delete').click();
  await expect(page.getByTestId('confirm')).toBeVisible();
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await expect(page.getByTestId('ws-tab')).toHaveCount(1);
  await expect(activeWs(page)).toHaveText(mainName);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.getByTestId('ws-tab').click({ button: 'right' });
  await expect(page.getByTestId('ws-delete')).toBeDisabled();
  await page.keyboard.press('Escape');
  await settle(page);
  await app.close();

  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.workspaces).toHaveLength(1);
  expect(saved.tabs).toHaveLength(1);
  expect(saved.windows).toHaveLength(1);
});
