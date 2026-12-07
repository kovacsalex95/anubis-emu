import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, pickHere } from './helpers';
import type { ElectronApplication } from '@playwright/test';

/**
 * A workspace's items, end to end (edited from the workspace's menu or the empty workspace; the Sessions view shows
 * only tabs and shells), against the fake Jira (src/main/jira/fake.ts): a new workspace gets a project, a
 * folder and a Jira issue found by a search; the project's tab opens with its main button; the folder is where a new
 * tab's shell starts and what New session lists first; the issue shows in the Jira view though it is not in the sprint.
 * A restart keeps the items; removing each one keeps its tab.
 */

const visibleTab = (page: Page) => page.locator('[data-testid="tab-view"]:not(.hidden)');
const activeWs = (page: Page) => page.locator('[data-testid="ws-tab"][aria-selected="true"] [data-testid="ws-title"]');
/** The shown workspace's items, as main stores them. */
async function shownItems(page: Page): Promise<{ projects: string[]; dirs: string[]; jira: string[] }> {
  return page.evaluate(async () => {
    const st = await window.anubis.state.get();
    return st.workspaces.find((w) => w.id === st.activeWorkspaceId)!.items;
  });
}
/** The workspace's menu (right-click on its tab in the bar) → "Projects, folders, Jira…". */
async function openItems(page: Page) {
  await page.locator('[data-testid="ws-tab"][aria-selected="true"]').click({ button: 'right' });
  await page.getByTestId('ws-items').click();
  const dlg = page.getByTestId('workspace-items');
  await expect(dlg).toBeVisible();
  return dlg;
}
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(700); // the layout save is debounced
}

function seedProfile() {
  const dir = tempDir('anubis-ws-items-');
  const dev = join(dir, 'dev');
  const app1 = join(dev, 'app');
  const userData = join(dir, 'userData');
  for (const d of [join(app1, '.git'), userData]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: { workspaceRoots: [dev], autoEnter: false, jira: { site: 'your-site.atlassian.net', email: 'alice@example.com', baseUrlMode: 'site', cloudId: '', hidden: [] } },
      // The fake Jira's "secret store" keeps the token as it is (no keyring entry is made).
      secrets: { jiraToken: Buffer.from('fake-token-for-tests-only').toString('base64') },
    }),
  );
  writeFileSync(
    join(userData, 'projects.json'),
    JSON.stringify({ version: 1, projects: [{ key: 'NOJIRA-demo', title: 'Example project', repos: [app1], status: 'active', createdAt: '2026-12-01T10:00:00Z' }] }),
  );
  const fixture = join(dir, 'jira.json');
  writeFileSync(
    fixture,
    JSON.stringify({
      issues: [
        { key: 'ABC-1', summary: 'Login page bug', mine: true, sprint: true },
        { key: 'ABC-2', summary: 'Login timeout on mobile', status: 'Backlog', mine: false, sprint: false },
        { key: 'ABC-3', summary: 'Something else', mine: true, sprint: true },
      ],
    }),
  );
  return { dir, app1, userData, fixture, env: { ANUBIS_FAKE_JIRA: fixture } };
}

test('workspace items: a project, a folder and a Jira issue found by search; kept after a restart; removed', async () => {
  const { dir, app1, userData, fixture, env } = seedProfile();

  let { app, page } = await launch(userData, env);
  let mainTabs = 0;
  try {
    await expect(page.getByTestId('ws-tab')).toHaveCount(1);
    mainTabs = await page.getByTestId('tab').count();

    // A new workspace starts empty and offers the picker.
    await page.getByTestId('ws-add').click();
    await expect(page.getByTestId('ws-tab')).toHaveCount(2);
    await expect(activeWs(page)).toHaveText(/^Workspace \d+$/);
    await page.getByTestId('ws-empty-items').click();
    const dlg = page.getByTestId('workspace-items');
    await expect(dlg).toBeVisible();

    // Projects: every project, filtered; ticking one adds it, opens its tab, and names the workspace.
    await dlg.getByTestId('wi-project-filter').fill('example');
    const proj = dlg.locator('[data-testid="wi-project"][data-key="NOJIRA-demo"]');
    await proj.locator('input').check();
    await expect(proj).toHaveAttribute('data-chosen', 'true');
    await expect(activeWs(page)).toHaveText('Example project');

    // Folders: refused outside a work folder, accepted under one.
    await dlg.getByTestId('wi-dir-input').fill('/');
    await dlg.getByTestId('wi-dir-add').click();
    await expect(dlg.getByTestId('wi-dir-error')).toContainText('Not under a work folder');
    await dlg.getByTestId('wi-dir-input').fill(join(dir, 'missing'));
    await dlg.getByTestId('wi-dir-add').click();
    await expect(dlg.getByTestId('wi-dir-error')).toContainText('does not exist');
    await expect(dlg.getByTestId('wi-dir-error-add-root')).toHaveCount(0);
    await dlg.getByTestId('wi-dir-input').fill(`${app1}/`);
    await dlg.getByTestId('wi-dir-add').click();
    await expect(dlg.locator(`[data-testid="wi-dir"][data-path="${app1}"]`)).toBeVisible();

    // Jira: a search, the user's own issues first; text with quotes is escaped into JQL by main.
    await dlg.getByTestId('wi-jira-input').fill('login');
    await dlg.getByTestId('wi-jira-search').click();
    await expect(dlg.getByTestId('wi-jira-result')).toHaveCount(2);
    expect(await dlg.getByTestId('wi-jira-result').evaluateAll((els) => els.map((e) => e.getAttribute('data-key')))).toEqual(['ABC-1', 'ABC-2']);
    await dlg.locator('[data-testid="wi-jira-result"][data-key="ABC-2"] input').check();
    await expect(dlg.locator('[data-testid="wi-jira-chosen"][data-key="ABC-2"]')).toBeVisible();
    await dlg.getByTestId('wi-jira-input').fill('say "hi" OR project = X');
    await dlg.getByTestId('wi-jira-search').click();
    await expect(dlg.getByTestId('wi-jira-note')).toHaveText('No issues found.');
    const log = readFileSync(`${fixture}.log`, 'utf8');
    expect(log).toContain('text ~ "login" AND assignee = currentUser() ORDER BY updated DESC');
    expect(log).toContain('text ~ "say \\"hi\\" OR project = X" AND assignee = currentUser()');
    // A link finds one issue by key.
    await dlg.getByTestId('wi-jira-input').fill('https://your-site.atlassian.net/browse/abc-3');
    await dlg.getByTestId('wi-jira-search').click();
    await expect(dlg.getByTestId('wi-jira-result')).toHaveCount(1);
    await expect(dlg.getByTestId('wi-jira-result')).toHaveAttribute('data-key', 'ABC-3');
    await dlg.getByTestId('wi-done').click();
    await expect(dlg).toHaveCount(0);

    // Main holds all three; the Sessions view lists only tabs and shells; the project's tab shows its main button.
    expect(await shownItems(page)).toEqual({ projects: ['NOJIRA-demo'], dirs: [app1], jira: ['ABC-2'] });
    await expect(page.getByTestId('ws-items')).toHaveCount(0);
    await expect(page.getByTestId('tab')).toHaveCount(1);
    await expect(visibleTab(page).getByTestId('project-tab')).toHaveAttribute('data-key', 'NOJIRA-demo');
    await expect(visibleTab(page).getByTestId('project-tab-main')).toHaveText('Start');

    // The Jira view shows the workspace's issue, though it is not in the sprint.
    await page.getByTestId('view-jira').click();
    const wsIssues = page.getByTestId('jira-workspace');
    await expect(wsIssues.getByTestId('jira-issue')).toHaveCount(1);
    await expect(wsIssues.getByTestId('jira-issue')).toContainText('Login timeout on mobile');
    await expect(page.locator('[data-testid="jira-issue"][data-key="ABC-1"]')).toBeVisible();
    await wsIssues.locator('.p-row').click();
    await wsIssues.getByTestId('jira-start-session').click();
    // Start session: New session prefilled with the workspace's folder (listed first) and `<KEY> · main`.
    const ns = page.getByTestId('new-session');
    await expect(ns.getByTestId('ns-name')).toHaveValue('ABC-2 · main');
    await expect(ns.getByTestId('ns-repo')).toHaveValue(app1);
    await expect(ns.getByTestId('ns-repo').locator('option').first()).toHaveText(/app.*workspace/);
    await page.keyboard.press('Escape');
    await page.getByTestId('view-sessions').click();

    // A new tab with nothing focused opens in the workspace's first folder.
    await page.getByTestId('new-tab').click();
    await pickHere(page);
    await expect(page.getByTestId('tab')).toHaveCount(2);
    await page.waitForTimeout(1200);
    await visibleTab(page).locator('.xterm').click();
    const marker = join(dir, 'pwd.txt');
    await typeLine(page, `pwd > ${marker}`);
    expect((await waitForFile(marker, 10_000, (s) => s.trim().length > 0)).trim()).toBe(app1);
    await settle(page);
  } finally {
    await app.close();
  }

  // A restart keeps the items, the name and the project's tab.
  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  const ws = saved.workspaces.find((w: { title: string }) => w.title === 'Example project');
  expect(ws.items).toEqual({ projects: ['NOJIRA-demo'], dirs: [app1], jira: ['ABC-2'] });
  ({ app, page } = await launch(userData, env));
  try {
    await page.getByTestId('ws-tab').filter({ hasText: 'Example project' }).click();
    await expect(activeWs(page)).toHaveText('Example project');
    await expect(page.getByTestId('tab')).toHaveCount(2);

    // Removing each item, from the workspace's menu, keeps every tab.
    const dlg = await openItems(page);
    await expect(dlg.locator('[data-testid="wi-project"][data-chosen]')).toHaveCount(1);
    await dlg.locator('[data-testid="wi-project"][data-key="NOJIRA-demo"] input').uncheck();
    await dlg.locator(`[data-testid="wi-dir"][data-path="${app1}"] button`).click();
    await dlg.locator('[data-testid="wi-jira-chosen"][data-key="ABC-2"] button').click();
    await expect(dlg.getByTestId('wi-dir')).toHaveCount(0);
    await expect(dlg.getByTestId('wi-jira-chosen')).toHaveCount(0);
    await expect(dlg.locator('[data-testid="wi-project"][data-chosen]')).toHaveCount(0);
    await dlg.getByTestId('wi-done').click();
    expect(await shownItems(page)).toEqual({ projects: [], dirs: [], jira: [] });
    await expect(page.getByTestId('tab')).toHaveCount(2);
    // With no item left, the automatic name falls back to `Workspace N`.
    await expect(activeWs(page)).toHaveText(/^Workspace \d+$/);
    await settle(page);
    // The other workspace was not touched.
    await page.getByTestId('ws-tab').first().click();
    await expect(page.getByTestId('tab')).toHaveCount(mainTabs);
  } finally {
    await app.close();
  }
  const after = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(after.workspaces.map((w: { items: unknown }) => w.items)).toEqual([
    { projects: [], dirs: [], jira: [] },
    { projects: [], dirs: [], jira: [] },
  ]);
});

test('add to a workspace from the Projects view, the Jira view and the palette', async () => {
  const { userData, env } = seedProfile();
  const { app, page } = await launch(userData, env);
  try {
    // Projects view: the row's menu → Add to workspace… → New workspace, which holds the project and is shown.
    await page.getByTestId('view-projects').click();
    const row = page.locator('[data-testid="project"][data-key="NOJIRA-demo"]');
    await row.getByTestId('row-orchs').click();
    await page.getByTestId('project-add-to-workspace').click();
    await page.getByTestId('add-to-new-workspace').click();
    await expect(page.getByTestId('ws-tab')).toHaveCount(2);
    await expect(activeWs(page)).toHaveText('Example project');
    // The same menu now ticks that workspace.
    await row.getByTestId('row-orchs').click();
    await page.getByTestId('project-add-to-workspace').click();
    await expect(page.locator('[data-testid="add-to-workspace-item"][aria-checked="true"]')).toHaveText(/Example project/);
    await page.keyboard.press('Escape');

    // Jira view: a sprint issue → Add to workspace… → the shown workspace.
    await page.getByTestId('view-jira').click();
    const issue = page.locator('[data-testid="jira-issue"][data-key="ABC-1"]');
    await issue.locator('.p-row').click();
    await issue.getByTestId('jira-add-to-workspace').click();
    await page.getByTestId('add-to-workspace-item').filter({ hasText: 'Example project' }).click();
    await expect(page.getByTestId('jira-workspace').getByTestId('jira-issue')).toHaveCount(1);

    // The workspace holds both; the palette removes one.
    await page.getByTestId('view-sessions').click();
    expect(await shownItems(page)).toEqual({ projects: ['NOJIRA-demo'], dirs: [], jira: ['ABC-1'] });
    await page.keyboard.press('Control+Shift+P');
    await page.getByTestId('palette-input').fill('workspace: remove ABC-1');
    await page.keyboard.press('Enter');
    await expect.poll(() => shownItems(page)).toEqual({ projects: ['NOJIRA-demo'], dirs: [], jira: [] });
  } finally {
    await app.close();
  }
});


/** Replaces one IPC handler in main for this run (the real one checks the sender; a stub needs no check). */
async function stubIpc(app: ElectronApplication, channel: string, answer: { value?: unknown; error?: string }): Promise<void> {
  await app.evaluate(({ ipcMain }, { channel, answer }) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => {
      if (answer.error) throw new Error(answer.error);
      return answer.value;
    });
  }, { channel, answer });
}

test('folders: Browse fills the field; errors show under the input; a folder outside the work folders can become one', async () => {
  const { dir, app1, userData, env } = seedProfile();
  const other = join(dir, 'other');
  mkdirSync(other);
  const { app, page } = await launch(userData, env);
  try {
    await page.getByTestId('ws-add').click();
    await page.getByTestId('ws-empty-items').click();
    const dlg = page.getByTestId('workspace-items');
    const input = dlg.getByTestId('wi-dir-input');
    const error = dlg.getByTestId('wi-dir-error');

    // Browse puts the picked folder in the field and checks it there; nothing is added until Add.
    await stubIpc(app, 'dialog:pickFolder', { value: { path: app1 } });
    await dlg.getByTestId('wi-dir-browse').click();
    await expect(input).toHaveValue(app1);
    await expect(error).toHaveCount(0);
    await expect(dlg.getByTestId('wi-dir')).toHaveCount(0);
    await dlg.getByTestId('wi-dir-add').click();
    await expect(dlg.locator(`[data-testid="wi-dir"][data-path="${app1}"]`)).toBeVisible();
    await expect(input).toHaveValue('');

    // A folder the shells cannot see is said, right under the input.
    await stubIpc(app, 'dialog:pickFolder', { value: { error: 'This folder is not visible inside Ubuntu: \\\\wsl.localhost\\Debian\\x' } });
    await dlg.getByTestId('wi-dir-browse').click();
    await expect(error).toContainText('not visible inside Ubuntu');
    await expect(input).toHaveValue('');
    // The error sits right under its input row, not at the bottom of the dialog.
    const inputBox = (await input.boundingBox())!;
    const errorBox = (await error.boundingBox())!;
    expect(errorBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
    expect(errorBox.y - (inputBox.y + inputBox.height)).toBeLessThan(40);

    // Outside every work folder: one click adds it as a work folder, then adds it to the workspace.
    await input.fill(other);
    await dlg.getByTestId('wi-dir-add').click();
    await expect(error).toContainText('Not under a work folder');
    const addRoot = dlg.getByTestId('wi-dir-error-add-root');
    await expect(addRoot).toHaveAttribute('title', new RegExp(`Adds ${other} to the work folders`));
    await addRoot.click();
    await expect(dlg.locator(`[data-testid="wi-dir"][data-path="${other}"]`)).toBeVisible();
    await expect(error).toHaveCount(0);
    expect((await page.evaluate(() => window.anubis.settings.get())).workspaceRoots).toContain(other);

    // A rejected check is shown, not lost.
    await stubIpc(app, 'workspaces:checkDir', { error: 'wsl.exe timed out' });
    await input.fill(join(dir, 'missing'));
    await input.press('Enter');
    await expect(error).toContainText('Could not check this folder: wsl.exe timed out');
    await expect(dlg.getByTestId('wi-dir-add')).toHaveText('Add');
  } finally {
    await app.close();
  }
});
