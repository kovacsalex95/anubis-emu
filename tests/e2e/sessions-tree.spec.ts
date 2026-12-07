import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, openNewSession } from './helpers';

test('a worker launch file is a ghost under its orchestrator; Launch opens its child split to the right', async () => {
  const dir = realpathSync(tempDir('anubis-tree-'));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo-a');
  const orchRepo = join(devRoot, 'orch-repo');
  const docs = join(orchRepo, 'docs');
  const meta = join(devRoot, 'meta');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(meta, 'scripts'), { recursive: true });
  writeFileSync(
    join(meta, 'scripts', 'snapshot.py'),
    `import json\nprint(json.dumps({"projects": {"PROJ-7": {"key": "PROJ-7", "title": "Fixture", "status": "running", "docs": ${JSON.stringify(docs)}, "orchestrator_session": "PROJ-7 · orch"}}, "sessions": [], "errors": []}))\n`,
  );
  const work = join(docs, 'work', '2026-12-04-1-A');
  mkdirSync(work, { recursive: true });
  const prompt = join(work, 'prompt.md');
  writeFileSync(prompt, 'Work on 1-A `touch PWNED` $HOME\n');
  writeFileSync(
    `${prompt}.launch.json`,
    JSON.stringify({ version: 1, key: 'PROJ-7', cwd: repo, name: 'PROJ-7 · w 1-A', promptPath: prompt, worktree: null, permissionMode: 'default', createdAt: '2026-12-04T09:10:00+01:00', note: 'start now' }),
  );
  const argvFile = join(dir, 'argv');

  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.evaluate(([d, m]) => window.anubis.settings.set({ workspaceRoots: [d!], metaRoot: m!, autoEnter: false }), [devRoot, meta]);
  await page.reload();
  await expect(page.getByTestId('win-tab')).toHaveCount(1);

  // No orchestrator yet: the ghost sits in the "Ready jobs" pseudo-tab (no PROJ-7 tab).
  await expect(page.getByTestId('ghost')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId('ready-group')).toHaveCount(1);
  await expect(page.getByTestId('sb-jobs')).toContainText('1');

  // An orchestrator window (typed, not run: the session name is what counts).
  await openNewSession(page);
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('PROJ-7 · orch');
  await page.getByTestId('ns-launch').click();
  await expect(page.locator('.win-title', { hasText: 'PROJ-7 · orch' })).toHaveCount(1);
  const orchId = await page.locator('[data-testid="session-win"][data-role="orch"]').getAttribute('data-win-id');

  // The ghost moved under it: the row right after the orchestrator, one level deeper.
  const rows = page.locator('[role="tree"] [role="treeitem"]');
  const orchRow = page.locator(`[data-testid="session-win"][data-win-id="${orchId}"]`);
  await expect(page.getByTestId('ready-group')).toHaveCount(0);
  const ghost = page.getByTestId('ghost');
  await expect(ghost).toHaveAttribute('aria-level', '3');
  await expect(orchRow).toHaveAttribute('aria-level', '2');
  await expect(orchRow).toHaveAttribute('aria-expanded', 'true');
  await expect(ghost).toContainText('w 1-A');
  await expect(ghost).toContainText('start now');
  const order = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-win-id') ?? e.getAttribute('data-testid')));
  expect(order.indexOf('ghost')).toBe(order.indexOf(orchId) + 1);

  // Launch: a split right of the orchestrator, its child in the tree, the line typed and not run.
  await ghost.hover();
  await page.getByTestId('ghost-launch').click();
  await expect(page.locator('.win-title', { hasText: 'PROJ-7 · w 1-A' })).toHaveCount(1);
  await expect(page.getByTestId('ghost')).toHaveCount(0);
  const worker = page.locator('[data-testid="session-win"][data-role="worker"]');
  await expect(worker).toHaveAttribute('aria-level', '3');
  const workerId = (await worker.getAttribute('data-win-id'))!;
  const oBox = (await page.locator(`[data-testid="win-tab"][data-win-id="${orchId}"]`).boundingBox())!;
  const wBox = (await page.locator(`[data-testid="win-tab"][data-win-id="${workerId}"]`).boundingBox())!;
  expect(wBox.x).toBeGreaterThan(oBox.x + oBox.width / 2);
  expect(Math.abs(wBox.y - oBox.y)).toBeLessThan(4);
  await expect
    .poll(() => {
      const st = JSON.parse(readFileSync(join(dir, 'userData', 'state.json'), 'utf8'));
      return st.windows.find((w: { id: string }) => w.id === workerId)?.parentWinId;
    })
    .toBe(orchId);
  await page.waitForTimeout(1500);
  expect(existsSync(argvFile)).toBe(false); // typed, not submitted

  // The typed line is in the worker's shell: the user puts a fake claude in place and presses Enter themselves.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+k');
  await typeLine(page, `claude() { printf '%s\\0' "$@" > '${argvFile}'; }`);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Enter');
  const argv = (await waitForFile(argvFile, 10_000, (s) => s.length > 0)).split('\0').slice(0, -1);
  expect(argv.slice(2)).toEqual(['-n', 'PROJ-7 · w 1-A', 'Work on 1-A `touch PWNED` $HOME']);
  expect(existsSync(join(repo, 'PWNED'))).toBe(false);
  const st = JSON.parse(readFileSync(join(dir, 'userData', 'state.json'), 'utf8'));
  expect(st.handledLaunchFiles).toEqual([`${prompt}.launch.json`]);

  // Keyboard: from the tab row, ↓ to the orchestrator, → into its children, Enter focuses the worker... then the
  // orchestrator again with ↑ and Enter.
  await page.getByTestId('tab').first().click();
  await page.getByTestId('tab').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(orchRow).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(worker).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.pane-head.focused')).toHaveAttribute('data-win-id', workerId);
  // Enter focuses the worker's terminal on the next frame: wait for it, or it takes the focus back from the tab row.
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea'))).toBe(true);
  await page.getByTestId('tab').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(orchRow).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.pane-head.focused')).toHaveAttribute('data-win-id', orchId!);
  await app.close();
});

test('double-click edits a tab’s or a shell’s name and colour in one place; Escape keeps both', async () => {
  const { app, page } = await launch(join(tempDir('anubis-edit-'), 'userData'));
  try {
    const tabRow = page.getByTestId('tab').first();
    const winRow = page.getByTestId('session-win').first();
    const winId = (await winRow.getAttribute('data-win-id'))!;
    const editor = page.getByTestId('item-edit');
    const name = editor.getByTestId('item-edit-name');
    const swatch = (c: string) => editor.locator(`[data-testid="item-edit-color"][data-color="${c}"]`);
    const saved = () => page.evaluate(() => window.anubis.state.get());
    const tabOf = async () => (await saved()).tabs[0]!;
    const winOf = async () => (await saved()).windows.find((w) => w.id === winId)!;

    // A tab: rename and colour it in one go; Enter saves, and the name is now the user's.
    await expect(tabRow).toHaveAttribute('title', /Double-click/);
    await tabRow.dblclick({ position: { x: 120, y: 8 } });
    await expect(name).toBeFocused();
    await expect(editor.getByTestId('item-edit-auto')).toBeChecked();
    await page.keyboard.type('Work'); // the name was selected: typing replaces it
    await expect(editor.getByTestId('item-edit-auto')).not.toBeChecked();
    await swatch('green').click();
    await page.keyboard.press('Enter');
    await expect(editor).toHaveCount(0);
    await expect(tabRow.locator('.tab-title')).toHaveText('Work');
    await expect.poll(async () => { const t = await tabOf(); return [t.title, t.color, t.titleAuto]; }).toEqual(['Work', 'green', false]);

    // Escape keeps both.
    await tabRow.dblclick({ position: { x: 120, y: 8 } });
    await page.keyboard.type('Other');
    await swatch('red').click();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(tabRow.locator('.tab-title')).toHaveText('Work');
    expect((await tabOf()).color).toBe('green');

    // "Automatic name" brings the app's name back.
    await tabRow.dblclick({ position: { x: 120, y: 8 } });
    await editor.getByTestId('item-edit-auto').check();
    await expect(name).toHaveValue('Work');
    await page.keyboard.press('Enter');
    await expect(tabRow.locator('.tab-title')).not.toHaveText('Work');
    await expect.poll(async () => (await tabOf()).titleAuto).toBe(true);

    // A shell row: the same editor; a click outside saves.
    await winRow.dblclick();
    await expect(editor.locator('[data-color="none"]')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.type('my shell');
    await swatch('teal').click();
    await page.mouse.click(5, 300);
    await expect(editor).toHaveCount(0);
    const head = page.locator(`[data-testid="win-tab"][data-win-id="${winId}"]`);
    await expect(head.locator('.win-title')).toHaveText('my shell');
    await expect.poll(async () => { const w = await winOf(); return [w.title, w.color, w.titleAuto]; }).toEqual(['my shell', 'teal', false]);

    // The pane's title opens it too: "use the tab's colour" clears the window's own.
    await head.locator('.win-title').dblclick();
    await expect(name).toHaveValue('my shell');
    await swatch('none').click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await winOf()).color).toBeUndefined();
    await expect(head.locator('.win-title')).toHaveText('my shell');
  } finally {
    await app.close();
  }
});
