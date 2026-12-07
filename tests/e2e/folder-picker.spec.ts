import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile } from './helpers';

/**
 * A new shell starts as a folder picker (decisions.md "New shells start with a folder picker"): the source shell's
 * live folder first and preselected, the workspace's folders, home; ↑/↓ and Enter; Escape or × leave nothing behind;
 * + Add folder adds to the workspace and opens the shell there; a restart with a picker open shows no empty pane.
 */

type Saved = { tabs: { id: string; layout?: unknown }[]; windows: { id: string; tabId: string; cwd: string; parentWinId?: string }[]; workspaces: { id: string; items: { dirs: string[] } }[] };

function setup() {
  const dir = realpathSync(tempDir('anubis-picker-'));
  const work = join(dir, 'work');
  const a = join(work, 'a');
  const b = join(work, 'b');
  const sub = join(a, 'sub');
  const extra = join(work, 'extra');
  const userData = join(dir, 'userData');
  for (const d of [sub, b, extra, userData]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: { workspaceRoots: [work], autoEnter: false },
      workspaces: [{ id: 'ws-a', title: 'Work', color: 'blue', activeTabId: 't-a', items: { projects: [], dirs: [b], jira: [] } }],
      activeWorkspaceId: 'ws-a',
      tabs: [{ id: 't-a', title: 'Main', color: 'blue', workspaceId: 'ws-a' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: a }],
      activeTabId: 't-a',
    }),
  );
  return { dir, work, a, b, sub, extra, userData, saved: () => JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8')) as Saved };
}

const picker = (page: Page) => page.getByTestId('folder-picker');
const options = (page: Page) => picker(page).getByTestId('fp-option');
const paths = (page: Page) => options(page).evaluateAll((els) => els.map((e) => `${e.getAttribute('data-kind')}:${e.getAttribute('data-path')}`));
async function settle(page: Page) {
  await page.waitForTimeout(700); // the layout save is debounced
}
async function pwdOf(page: Page, winId: string, out: string): Promise<string> {
  await page.locator(`[data-testid="term-panel"][data-win-id="${winId}"]`).click();
  await typeLine(page, `pwd > ${out}`);
  return (await waitForFile(out)).trim();
}

test('the picker lists the live folder first, then the workspace folders and home; ↓ and Enter open the shell there', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData, { HOME: s.dir });
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
    await page.waitForTimeout(1200);
    await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();
    await typeLine(page, `cd '${s.sub}'`);
    await page.waitForTimeout(300);

    // Split right: a picker where the shell will be, nothing started yet.
    await page.keyboard.press('Control+Shift+E');
    await expect(picker(page)).toBeFocused();
    await expect(page.getByTestId('pending-tab')).toHaveText(/New shell/);
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
    await expect.poll(() => paths(page)).toEqual([`source:${s.sub}`, `dir:${s.b}`, `home:${s.dir}`]);
    await expect(options(page).first()).toHaveAttribute('aria-selected', 'true');
    expect((await page.evaluate(() => window.anubis.state.get())).windows).toHaveLength(1);

    // ↓ chooses the workspace's folder; Enter turns the pane into a shell there, in the same place.
    const box = (await picker(page).boundingBox())!;
    await page.keyboard.press('ArrowDown');
    await expect(options(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    const st = await page.evaluate(() => window.anubis.state.get());
    const win = st.windows.find((w) => w.id !== 'w-a')!;
    expect(win.cwd).toBe(s.b);
    const term = (await page.locator(`[data-testid="term-panel"][data-win-id="${win.id}"]`).boundingBox())!;
    expect(Math.round(term.x)).toBe(Math.round(box.x));
    await page.waitForTimeout(1200);
    expect(await pwdOf(page, win.id, join(s.dir, 'pwd-b.txt'))).toBe(s.b);
  } finally {
    await app.close();
  }
});

test('Escape and × leave no window and no layout entry; a New tab picker closed takes its tab with it', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(1);

    await page.getByTestId('split-right').first().click({ force: true });
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await page.getByTestId('new-shell').click();
    await expect(picker(page)).toBeVisible();
    await page.getByTestId('pending-close').click();
    await expect(picker(page)).toHaveCount(0);
    await settle(page);
    const saved = s.saved();
    expect(saved.windows.map((w) => w.id)).toEqual(['w-a']);
    expect(Object.keys((saved.tabs[0]!.layout as { panels: object }).panels)).toEqual(['w-a']);

    // New tab: a tab with one picker; Escape closes both.
    await page.getByTestId('new-tab').click();
    await expect(page.getByTestId('tab')).toHaveCount(2);
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tab')).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('+ Add folder adds it to the workspace and opens the shell there; × on a workspace folder removes it', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
    await page.getByTestId('new-shell').click();
    await expect(picker(page)).toBeVisible();

    // A folder outside the work folders is refused under the field, with the way out.
    await picker(page).getByTestId('fp-add').click();
    await picker(page).getByTestId('fp-add-input').fill('/');
    await picker(page).getByTestId('fp-add-input').press('Enter');
    await expect(picker(page).getByTestId('fp-error')).toContainText('Not under a work folder');
    await expect(picker(page).getByTestId('fp-error-add-root')).toBeVisible();

    await picker(page).getByTestId('fp-add-input').fill(s.extra);
    await picker(page).getByTestId('fp-add-go').click();
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    const st = await page.evaluate(() => window.anubis.state.get());
    expect(st.windows.find((w) => w.id !== 'w-a')!.cwd).toBe(s.extra);
    expect(st.workspaces[0]!.items.dirs).toEqual([s.b, s.extra]);

    // The next picker, from that shell, has it first (once: it is the source and a workspace folder); × takes a
    // workspace folder out (the shell in it stays).
    await page.getByTestId('new-shell').click();
    await expect.poll(async () => (await paths(page)).slice(0, 2)).toEqual([`source:${s.extra}`, `dir:${s.b}`]);
    await picker(page).locator(`[data-kind="dir"][data-path="${s.b}"] [data-testid="fp-remove"]`).click();
    await expect(picker(page).locator(`[data-path="${s.b}"]`)).toHaveCount(0);
    expect((await page.evaluate(() => window.anubis.state.get())).workspaces[0]!.items.dirs).toEqual([s.extra]);
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
  } finally {
    await app.close();
  }
});

test('a restart with a picker open shows no empty pane', async () => {
  const s = setup();
  let { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
    await page.getByTestId('new-shell').click();
    await expect(picker(page)).toBeVisible();
    // Something that saves the layout happens while the picker is open.
    await page.getByTestId('new-tab').click();
    await expect(page.getByTestId('tab')).toHaveCount(2);
    await settle(page);
  } finally {
    await app.close();
  }
  const saved = s.saved();
  expect(saved.windows.map((w) => w.id)).toEqual(['w-a']);
  expect(JSON.stringify(saved.tabs.find((t) => t.id === 't-a')!.layout ?? {})).not.toMatch(/"w-(?!a")/);
  ({ app, page } = await launch(s.userData));
  try {
    await page.getByTestId('tab').filter({ hasText: /./ }).first().click();
    await page.waitForTimeout(800);
    await expect(page.locator('[data-testid="tab-view"]:not(.hidden) .dv-groupview')).toHaveCount(1);
    await expect(page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="win-tab"]')).toHaveCount(1);
    await expect(page.getByTestId('folder-picker')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
