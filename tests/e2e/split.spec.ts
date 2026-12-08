import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, sessionsMenu, pickHere } from './helpers';

type Node = { type: 'branch' | 'leaf'; data: Node[] | { views: string[] } };

/** The orientation of each branch that holds `id` in its subtree, outermost first. */
function pathTo(node: Node, id: string, orientation: string, out: string[] = []): string[] | null {
  if (node.type === 'leaf') return (node.data as { views: string[] }).views.includes(id) ? out : null;
  const children = node.data as Node[];
  for (const c of children) {
    const r = pathTo(c, id, orientation === 'HORIZONTAL' ? 'VERTICAL' : 'HORIZONTAL', [...out, orientation]);
    if (r) return r;
  }
  return null;
}

test('split right, then split down from the new window; both get a shell in the cwd', async () => {
  const dir = tempDir('anubis-a-split-');
  const userData = join(dir, 'userData');
  // One tab, one shell window, in a folder of its own (main keeps a known window's cwd, so seed it on disk).
  const work = join(dir, 'work');
  mkdirSync(work, { recursive: true });
  mkdirSync(userData, { recursive: true });
  const seed = {
    version: 1,
    tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
    windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: work }],
    activeTabId: 't-a',
  };
  writeFileSync(join(userData, 'state.json'), JSON.stringify(seed));
  const { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.waitForTimeout(1200);

  await page.locator('[data-testid="term-panel"]').first().click();
  await sessionsMenu(page, 'tab-new-shell');
  await expect(page.getByTestId('win-tab')).toHaveCount(2);
  await page.waitForTimeout(1200);
  const second = page.locator('[data-testid="term-panel"]').nth(1);
  await second.click();
  await page.keyboard.press('Control+Shift+O');
  await pickHere(page);
  await expect(page.getByTestId('win-tab')).toHaveCount(3);
  await page.waitForTimeout(1500);

  const st = await page.evaluate(() => window.anubis.state.get());
  const [a, b, c] = st.windows.map((w) => w.id);
  expect(st.windows.every((w) => w.cwd === work)).toBe(true);
  const layout = st.tabs[0]!.layout as { grid: { root: Node; orientation: string } };
  const root = layout.grid.root;
  // a and b sit side by side (one horizontal branch); c is below b (a vertical branch inside it).
  expect(pathTo(root, a!, layout.grid.orientation)).toEqual(['HORIZONTAL']);
  expect(pathTo(root, b!, layout.grid.orientation)).toEqual(['HORIZONTAL', 'VERTICAL']);
  expect(pathTo(root, c!, layout.grid.orientation)).toEqual(['HORIZONTAL', 'VERTICAL']);

  // Both new windows have a working shell, started in the first window's cwd.
  for (const [n, id] of [[1, b], [2, c]] as const) {
    await page.locator(`[data-testid="term-panel"][data-win-id="${id}"]`).click();
    await typeLine(page, `pwd > ${join(dir, `pwd-${n}.txt`)}`);
    expect((await waitForFile(join(dir, `pwd-${n}.txt`))).trim()).toBe(work);
  }
  await app.close();
  expect(JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8')).windows).toHaveLength(3);
});
