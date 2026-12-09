import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, pickHere, tabNewShell, tempDir } from './helpers';

/** decisions.md "+ Shell is a row of its tab". */

/** Three tabs: A (shown, one shell), B (one shell, in its own folder), C (empty). */
function setup() {
  const dir = realpathSync(tempDir('anubis-tab-shell-'));
  const a = join(dir, 'a');
  const b = join(dir, 'b');
  mkdirSync(a);
  mkdirSync(b);
  const userData = join(dir, 'userData');
  mkdirSync(userData, { recursive: true });
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      tabs: [
        { id: 't-a', title: 'Tab A', color: 'blue' },
        { id: 't-b', title: 'Tab B', color: 'green' },
        { id: 't-c', title: 'Tab C', color: 'red' },
      ],
      windows: [
        { id: 'w-a', tabId: 't-a', title: 'shell a', kind: 'shell', cwd: a },
        { id: 'w-b', tabId: 't-b', title: 'shell b', kind: 'shell', cwd: b },
      ],
      activeTabId: 't-a',
      settings: { workspaceRoots: [dir] },
    }),
  );
  return { dir, a, b, userData };
}

const state = (page: Page) => page.evaluate(() => window.anubis.state.get());
const shown = (page: Page) => page.locator('[data-testid="tab"][aria-current="true"]');

test('the Sessions header keeps only New tab; every tab ends with a + Shell row lined up with its shells', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    await expect(page.getByTestId('new-tab')).toBeVisible();
    await expect(page.getByTestId('new-shell')).toHaveCount(0);

    // One per tab, the empty tab's too, each the last row of its tab.
    await expect(page.getByTestId('tab-new-shell')).toHaveCount(3);
    const order = await page
      .locator('[role="tree"] [role="treeitem"]')
      .evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')}:${e.getAttribute('data-tab-id') ?? e.getAttribute('data-win-id')}`));
    expect(order).toEqual(['tab:t-a', 'session-win:w-a', 'tab-new-shell:t-a', 'tab:t-b', 'session-win:w-b', 'tab-new-shell:t-b', 'tab:t-c', 'tab-new-shell:t-c']);
    const add = await tabNewShell(page, 't-a');
    await expect(add).toHaveAttribute('aria-level', '2');
    await expect(add).toHaveAttribute('role', 'treeitem');

    // Quiet text left-aligned with the shells (its icon where a shell row's status dot starts), a button on hover.
    const left = async (sel: string) => (await page.locator(sel).boundingBox())!.x;
    const shellX = await left('[data-testid="session-win"][data-win-id="w-a"] [data-testid="status-dot"]');
    for (const id of ['t-a', 't-c']) {
      const btn = `[data-testid="tab-new-shell"][data-tab-id="${id}"] .s-add-btn`;
      expect(Math.abs((await left(`${btn} svg`)) - shellX)).toBeLessThan(0.5);
      await expect(page.locator(btn)).toHaveText('Shell');
    }
    const addBtn = '[data-testid="tab-new-shell"][data-tab-id="t-a"] .s-add-btn';
    const look = (sel: string) => page.locator(sel).evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, color: c.color }; });
    const rest = await look(addBtn);
    expect(rest.bg).toBe('rgba(0, 0, 0, 0)');
    expect(rest.color).not.toBe((await look('[data-testid="new-tab"]')).color);
    // On hover the whole row lights up, as large as a shell row, with a pointer; the text inside stays clear.
    const addRow = '[data-testid="tab-new-shell"][data-tab-id="t-a"]';
    const shellRow = '[data-testid="session-win"][data-win-id="w-a"]';
    const rowLook = (sel: string) => page.locator(sel).evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, cursor: c.cursor }; });
    expect((await rowLook(addRow)).bg).toBe('rgba(0, 0, 0, 0)');
    await page.locator(addRow).hover();
    await expect.poll(async () => (await rowLook(addRow)).bg).not.toBe('rgba(0, 0, 0, 0)');
    expect((await rowLook(addRow)).cursor).toBe('pointer');
    expect((await look(addBtn)).bg).toBe('rgba(0, 0, 0, 0)');
    await expect.poll(async () => (await look(addBtn)).color).not.toBe(rest.color);
    const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
    const [a, s] = [await box(addRow), await box(shellRow)];
    expect([a.x, a.width, a.height]).toEqual([s.x, s.width, s.height]);
    await page.mouse.move(0, 0);

    // Hidden while its tab is collapsed, back when it is opened again (an empty tab can be collapsed too).
    for (const id of ['t-a', 't-c']) {
      const tabRow = page.locator(`[data-testid="tab"][data-tab-id="${id}"]`);
      await tabRow.locator('.s-chev').click();
      await expect(tabRow).toHaveAttribute('aria-expanded', 'false');
      await expect(await tabNewShell(page, id)).toHaveCount(0);
      await tabRow.locator('.s-chev').click();
      await expect(await tabNewShell(page, id)).toHaveCount(1);
    }
  } finally {
    await app.close();
  }
});

test('+ Shell opens the shell in its own tab, showing that tab first, beside its active pane and in its folder', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    await expect(shown(page)).toHaveAttribute('data-tab-id', 't-a');

    // Tab B is not the shown one: its + Shell shows it, then the picker opens there with B's folder first.
    await (await tabNewShell(page, 't-b')).click();
    await expect(shown(page)).toHaveAttribute('data-tab-id', 't-b');
    await expect(page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="folder-picker"]')).toBeVisible();
    await expect(page.locator('[data-testid="folder-picker"] [data-kind="source"]')).toHaveAttribute('data-path', s.b);
    await pickHere(page);
    await expect.poll(async () => (await state(page)).windows.length).toBe(3);
    const st = await state(page);
    const made = st.windows.find((w) => !['w-a', 'w-b'].includes(w.id))!;
    expect(made.tabId).toBe('t-b');
    expect(made.cwd).toBe(s.b);
    // Split right of B's pane: both side by side in B's layout.
    await expect.poll(async () => {
      const layout = (await state(page)).tabs.find((t) => t.id === 't-b')!.layout as { grid?: { root: unknown; orientation: string } } | undefined;
      return JSON.stringify(layout?.grid ?? {});
    }).toMatch(new RegExp(`^\\{"root":\\{"type":"branch".*"w-b".*"${made.id}".*"orientation":"HORIZONTAL"\\}$`));

    // The empty tab gets its first shell the same way.
    await (await tabNewShell(page, 't-c')).click();
    await expect(shown(page)).toHaveAttribute('data-tab-id', 't-c');
    await pickHere(page);
    await expect.poll(async () => (await state(page)).windows.filter((w) => w.tabId === 't-c').length).toBe(1);
  } finally {
    await app.close();
  }
});

test('+ Shell works by keyboard: the arrow keys reach it and Enter opens the picker', async () => {
  const s = setup();
  const { app, page } = await launch(s.userData);
  try {
    await expect(page.getByTestId('win-tab')).toHaveCount(2);
    const row = page.locator('[data-testid="session-win"][data-win-id="w-b"]');
    await row.focus();
    await page.keyboard.press('ArrowDown');
    const add = await tabNewShell(page, 't-b');
    await expect(add).toBeFocused();
    // The arrow keys go on past it to the next tab.
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-testid="tab"][data-tab-id="t-c"]')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(add).toBeFocused();
    // Left goes to its tab, as from any child row.
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-testid="tab"][data-tab-id="t-b"]')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(add).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(shown(page)).toHaveAttribute('data-tab-id', 't-b');
    await pickHere(page);
    await expect.poll(async () => (await state(page)).windows.filter((w) => w.tabId === 't-b').length).toBe(2);

    // Space works too.
    await (await tabNewShell(page, 't-c')).focus();
    await page.keyboard.press('Space');
    await pickHere(page);
    await expect.poll(async () => (await state(page)).windows.filter((w) => w.tabId === 't-c').length).toBe(1);
  } finally {
    await app.close();
  }
});
