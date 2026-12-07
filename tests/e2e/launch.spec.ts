import { expect, test } from '@playwright/test';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile, openNewSession } from './helpers';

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

  await openNewSession(page);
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
  expect(res).toEqual({ ok: false, error: 'the directory is not under a work folder', outside: dir });
  await app.close();
});

test('a shell’s Claude Code and Claude Session buttons: a starter prompt by file, hidden while Claude runs, disabled while busy', async () => {
  const dir = realpathSync(tempDir('anubis-here-'));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo-a');
  const bin = join(dir, 'bin');
  const state = join(dir, 'state');
  const userData = join(dir, 'userData');
  for (const d of [join(repo, '.git'), bin, userData]) mkdirSync(d, { recursive: true });
  // A process named `claude` that lives a few seconds: what the status engine sees while Claude Code runs.
  copyFileSync('/bin/sleep', join(bin, 'claude'));
  const argvFile = join(dir, 'argv');
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: { workspaceRoots: [devRoot], autoEnter: true },
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', titleAuto: true, kind: 'shell', cwd: repo }],
      activeTabId: 't-a',
    }),
  );
  const { app, page } = await launch(userData, { XDG_STATE_HOME: state });
  try {
    const head = page.locator('[data-testid="win-tab"][data-win-id="w-a"]');
    const code = head.getByTestId('pane-claude-code');
    const session = head.getByTestId('pane-claude-session');
    // A fresh shell shows both, without hovering.
    await expect(code).toBeVisible();
    await expect(session).toBeVisible();
    await expect(code).toBeEnabled();
    await page.waitForTimeout(1200);

    // The fake `claude`: records its arguments, then runs a few seconds as a process named claude.
    await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();
    await typeLine(page, `claude() { printf '%s\\0' "$@" > '${argvFile}'; '${join(bin, 'claude')}' 4; }`);

    // A program in the foreground: disabled, and said why.
    await typeLine(page, 'sleep 3');
    await expect(code).toBeDisabled({ timeout: 5000 });
    await expect(code).toHaveAttribute('title', 'The shell is busy');
    await expect(code).toBeEnabled({ timeout: 8000 });

    // Claude Code with a starter prompt: typed into this shell, the prompt passed by a file of main's.
    await code.click();
    const dlg = page.getByTestId('claude-code');
    await expect(dlg.getByTestId('cc-prompt')).toBeFocused();
    await page.keyboard.type('Fix the "bug" in $HOME');
    await page.keyboard.press('Enter');
    await page.keyboard.type('`touch PWNED` and line 2');
    await dlg.getByTestId('cc-start').click();
    await expect(dlg).toHaveCount(0);
    const argv = (await waitForFile(argvFile, 10_000, (s) => s.length > 0)).split('\0').slice(0, -1);
    expect(argv.slice(2)).toEqual(['-n', 'repo-a', '--permission-mode', 'auto', 'Fix the "bug" in $HOME\n`touch PWNED` and line 2']);
    expect(existsSync(join(repo, 'PWNED'))).toBe(false);
    const prompts = readdirSync(join(state, 'anubis-emu', 'prompts'));
    expect(prompts).toEqual([expect.stringMatching(/^w-a-\d+\.md$/)]);
    expect(statSync(join(state, 'anubis-emu', 'prompts', prompts[0]!)).mode & 0o777).toBe(0o600);

    // While it runs, neither button shows; when it ends, both come back. The window is Claude's, named automatically.
    await expect(code).toHaveCount(0, { timeout: 5000 });
    await expect(session).toHaveCount(0);
    await expect(head.locator('.win-title')).toHaveText('repo-a');
    await expect(code).toBeVisible({ timeout: 15_000 });
    const win = (await page.evaluate(() => window.anubis.state.get())).windows[0]!;
    expect(win.kind).toBe('claude');
    expect(win.claude?.name).toBe('repo-a');

    // Claude Session: New session with "This shell" chosen and the shell's folder filled in; the name is numbered.
    await session.click();
    const ns = page.getByTestId('new-session');
    await expect(ns).toBeVisible();
    await expect(ns.getByTestId('ns-tab')).toHaveValue('__here__');
    await expect(ns.getByTestId('ns-tab').locator('option').first()).toHaveText('This shell');
    await expect(ns.getByTestId('ns-repo')).toHaveValue(repo);
    await expect(ns.getByTestId('ns-name')).toHaveValue('repo-a 2');
    await ns.getByTestId('ns-launch').click();
    await expect(ns).toHaveCount(0);
    await expect.poll(async () => (await waitForFile(argvFile)).includes('repo-a 2')).toBe(true);
    // Still one window: it started in this shell.
    await expect(page.getByTestId('win-tab')).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('Claude Code in a shell outside every work folder: refused in the modal, then added as a work folder and started', async () => {
  const dir = realpathSync(tempDir('anubis-here-out-'));
  const devRoot = join(dir, 'dev');
  const repo = join(devRoot, 'repo-a');
  const other = join(dir, 'other');
  const userData = join(dir, 'userData');
  for (const d of [join(repo, '.git'), other, userData]) mkdirSync(d, { recursive: true });
  const argvFile = join(dir, 'argv');
  writeFileSync(
    join(userData, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: { workspaceRoots: [devRoot], autoEnter: true },
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', titleAuto: true, kind: 'shell', cwd: repo }],
      activeTabId: 't-a',
    }),
  );
  const { app, page } = await launch(userData, { XDG_STATE_HOME: join(dir, 'state') });
  try {
    await page.waitForTimeout(1200);
    await page.locator('[data-testid="term-panel"][data-win-id="w-a"]').click();
    await typeLine(page, `claude() { printf '%s\\0' "$@" > '${argvFile}'; }`);
    await typeLine(page, `cd '${other}'`);
    const head = page.locator('[data-testid="win-tab"][data-win-id="w-a"]');
    await expect(head.getByTestId('pane-cwd')).toHaveText(other, { timeout: 6000 });

    await head.getByTestId('pane-claude-code').click();
    const dlg = page.getByTestId('claude-code');
    await dlg.getByTestId('cc-start').click();
    await expect(dlg.getByTestId('cc-error')).toContainText('the directory is not under a work folder');
    await dlg.getByTestId('cc-error-add-root').click();
    await expect(dlg).toHaveCount(0);
    const argv = (await waitForFile(argvFile, 10_000, (s) => s.length > 0)).split('\0').slice(0, -1);
    expect(argv.slice(2)).toEqual(['-n', 'other', '--permission-mode', 'auto']);
    expect((await page.evaluate(() => window.anubis.settings.get())).workspaceRoots).toEqual([devRoot, other]);
  } finally {
    await app.close();
  }
});
