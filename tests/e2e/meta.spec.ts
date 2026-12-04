import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, sessionsMenu } from './helpers';

const REAL_META = process.env.ANUBIS_META_ROOT ?? join(homedir(), 'dev', 'orchestrator');

test('with META present, the projects show with their statuses', async () => {
  test.skip(!existsSync(join(REAL_META, 'scripts', 'snapshot.py')), 'META is not on this machine');
  const dir = realpathSync(tempDir('anubis-meta-'));
  const { app, page } = await launch(join(dir, 'userData'));
  await page.getByTestId('view-projects').click();
  await expect(page.getByTestId('meta-project').first()).toBeVisible({ timeout: 30_000 });
  const n = await page.getByTestId('meta-project').count();
  const statuses = await page.getByTestId('meta-status').allTextContents();
  console.log(`META: ${n} projects, statuses ${[...new Set(statuses)].join(', ')}`);
  expect(n).toBeGreaterThan(0);
  for (const s of statuses) expect(['candidate', 'planning', 'ready', 'running', 'waiting', 'parked', 'done']).toContain(s);
  await app.close();
});

test('a launch.json fixture gives a card that launches correctly; a wrong META path is reported', async () => {
  const dir = realpathSync(tempDir('anubis-meta2-'));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo-a');
  const meta = join(devRoot, 'meta');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(meta, 'scripts'), { recursive: true });
  writeFileSync(
    join(meta, 'scripts', 'snapshot.py'),
    `import json\nprint(json.dumps({"projects": {"PROJ-7": {"key": "PROJ-7", "title": "Fixture project", "status": "ready"}}, "sessions": [], "errors": []}))\n`,
  );
  const prompts = join(meta, 'projects', 'PROJ-7', 'prompts');
  mkdirSync(prompts, { recursive: true });
  const prompt = join(prompts, '2026-12-03-orchestrator.md');
  writeFileSync(prompt, 'Orchestrate `touch PWNED` $HOME\n');
  writeFileSync(
    join(prompts, '2026-12-03-orchestrator.md.launch.json'),
    JSON.stringify({ version: 1, key: 'PROJ-7', cwd: repo, name: 'PROJ-7 · orch', promptPath: prompt, worktree: null, permissionMode: 'plan', createdAt: '2026-12-03T10:00:00Z' }),
  );
  const argvFile = join(dir, 'argv');

  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.evaluate(([d, m]) => window.anubis.settings.set({ workspaceRoots: [d!], metaRoot: m!, autoEnter: false }), [devRoot, meta]);
  await page.reload();
  await page.getByTestId('view-projects').click();
  await expect(page.getByTestId('meta-project')).toHaveCount(1);
  await expect(page.getByTestId('meta-status')).toHaveText('ready');
  await expect(page.getByTestId('launch-card')).toHaveCount(1);
  await expect(page.getByTestId('launch-card')).toContainText('PROJ-7 · orch, ready to launch');

  await page.getByTestId('card-launch').click();
  await page.keyboard.press('Control+Shift+Digit1'); // the Sessions view; the shortcut leaves the terminal focused
  await expect(page.locator('.tab-title', { hasText: 'PROJ-7' })).toHaveCount(1);
  await expect(page.locator('.win-title', { hasText: 'PROJ-7 · orch' })).toHaveCount(1);
  await expect(page.getByTestId('launch-card')).toHaveCount(0); // handled
  await page.waitForTimeout(1500);
  expect(existsSync(argvFile)).toBe(false); // typed, not run

  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+k');
  await typeLine(page, `claude() { printf '%s\\0' "$@" > '${argvFile}'; }`);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Enter');
  const argv = (await waitForFile(argvFile, 10_000, (s) => s.length > 0)).split('\0').slice(0, -1);
  expect(argv[0]).toBe('--session-id');
  expect(argv.slice(2)).toEqual(['-n', 'PROJ-7 · orch', '--permission-mode', 'plan', 'Orchestrate `touch PWNED` $HOME']);
  expect(existsSync(join(repo, 'PWNED'))).toBe(false);
  const st = JSON.parse(readFileSync(join(dir, 'userData', 'state.json'), 'utf8'));
  expect(st.handledLaunchFiles).toEqual([join(prompts, '2026-12-03-orchestrator.md.launch.json')]);
  const tab = st.tabs.find((t: { title: string }) => t.title === 'PROJ-7');
  expect(tab.projectKey).toBe('PROJ-7');

  // META's path wrong: the panel says so, and the rest works.
  await page.evaluate((m) => window.anubis.settings.set({ metaRoot: m }), join(dir, 'nowhere'));
  await page.reload();
  await page.getByTestId('view-projects').click();
  await expect(page.getByTestId('meta-error')).toContainText('META not found');
  await expect(page.getByTestId('launch-card')).toHaveCount(0);
  await page.getByTestId('view-sessions').click();
  const before = await page.getByTestId('win-tab').count();
  await sessionsMenu(page, 'new-shell');
  await expect(page.getByTestId('win-tab')).toHaveCount(before + 1);
  await app.close();
});
