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
