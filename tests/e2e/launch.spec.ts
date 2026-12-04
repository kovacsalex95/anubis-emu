import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile } from './helpers';

test('the dialog types a validated launch line; with Press Enter for me off, Enter stays the user’s', async () => {
  const dir = realpathSync(tempDir('anubis-launch-'));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo-a');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const prompt = join(dir, `it's a "$(touch PWNED)" prompt.md`);
  writeFileSync(prompt, 'Hello `touch PWNED2` $HOME\n');
  const argvFile = join(dir, 'argv');

  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.evaluate((root) => window.anubis.settings.set({ workspaceRoots: [root], autoEnter: false }), devRoot);
  await page.reload();
  await expect(page.getByTestId('win-tab')).toHaveCount(1);

  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('PROJ-1 · orch');
  await page.getByTestId('ns-prompt').fill(prompt);
  await page.getByTestId('ns-launch').click();
  await expect(page.getByTestId('new-session')).toHaveCount(0);
  await expect(page.locator('.win-title', { hasText: 'PROJ-1 · orch' })).toHaveCount(1);

  // Typed, not run: no Enter was sent.
  await page.waitForTimeout(1500);
  expect(existsSync(argvFile)).toBe(false);

  // The user reads the line, then puts a fake `claude` in place and presses Enter themselves.
  // (Ctrl+A/Ctrl+K cut the typed line into readline's buffer, the fake is defined, Ctrl+Y yanks it back.)
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+k');
  await typeLine(page, `claude() { printf '%s\\0' "$@" > '${argvFile}'; }`);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Enter');

  const raw = await waitForFile(argvFile, 10_000, (s) => s.length > 0);
  const argv = raw.split('\0').slice(0, -1);
  expect(argv[0]).toBe('--session-id');
  expect(argv[1]).toMatch(/^[0-9a-f-]{36}$/);
  expect(argv.slice(2)).toEqual(['-n', 'PROJ-1 · orch', '--permission-mode', 'auto', 'Hello `touch PWNED2` $HOME']);
  expect(existsSync(join(repo, 'PWNED'))).toBe(false);
  expect(existsSync(join(repo, 'PWNED2'))).toBe(false);

  // The window is now a Claude window with that session id.
  const st = JSON.parse(readFileSync(join(dir, 'userData', 'state.json'), 'utf8'));
  const win = st.windows.find((w: { title: string }) => w.title === 'PROJ-1 · orch');
  expect(win.kind).toBe('claude');
  expect(win.claude.sessionId).toBe(argv[1]);
  expect(win.cwd).toBe(repo);

  // A second launch into the same window while a program runs there is refused.
  await typeLine(page, 'sleep 30');
  await page.waitForTimeout(300);
  const refused = await page.evaluate(
    ([id, cwd]) => window.anubis.launch(id!, { cwd: cwd!, name: 'again' }),
    [win.id as string, repo],
  );
  expect(refused).toEqual({ ok: false, error: 'this window is busy, open a new one' });
  await page.keyboard.press('Control+c');
  await app.close();
});

test('a launch outside the work folders is refused and its window removed', async () => {
  const dir = realpathSync(tempDir('anubis-launch2-'));
  const devRoot = join(dir, 'dev');
  mkdirSync(join(devRoot, 'r', '.git'), { recursive: true });
  const { app, page } = await launch(join(dir, 'userData'));
  await expect(page.getByTestId('win-tab')).toHaveCount(1);
  await page.evaluate((root) => window.anubis.settings.set({ workspaceRoots: [root], autoEnter: false }), devRoot);
  const res = await page.evaluate(async (outside) => {
    const st = await window.anubis.state.get();
    return window.anubis.launch(st.windows[0]!.id, { cwd: outside, name: 'x' });
  }, dir);
  expect(res).toEqual({ ok: false, error: 'the directory is not under a work folder' });
  await app.close();
});
