import { expect, test } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';

/** git with no user or system config (no signing) and a fixed identity: the install and `add` commit. */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

/**
 * Settings → Integrations → Providers → Install META… with the defaults, then the import offers candidates from a plan folder and an orchestrator repo; adding both commits them in
 * META; Start on one types `/start <KEY>` into an auto-opened Planner and submits it. A fake `claude` on PATH stands in
 * for Claude Code (it records its argv and every submitted line; `claude agents --json` reports it idle).
 */
test('META: install into a temp folder, import two, Start types /start into an auto-opened Planner', async () => {
  const dir = tempDir('anubis-meta-');
  const home = join(dir, 'home');
  const dev = join(dir, 'dev');
  const userData = join(dir, 'userData');
  const bin = join(dir, 'bin');
  const run = join(dir, 'run');
  for (const d of [home, dev, userData, bin, run]) mkdirSync(d, { recursive: true });
  // import sources: a plan folder with an active handoff, and an orchestrator repo under the work folder
  const plan = join(home, '.claude', 'plans', 'ABC-7');
  mkdirSync(plan, { recursive: true });
  writeFileSync(join(plan, 'handoff-2026-12-01-thing.md'), '# Continuation: the thing\n**Status:** active    **Branch:** `main`\n');
  const orch = join(dev, 'orch-billing');
  mkdirSync(join(orch, 'work', 'step-1'), { recursive: true });
  writeFileSync(join(orch, 'CLAUDE.md'), '# billing orchestrator\n');
  writeFileSync(join(orch, 'work', 'step-1', 'prompt.md'), 'do it\n');

  const fake = join(bin, 'claude');
  writeFileSync(
    fake,
    `#!/bin/sh
if [ "$1" = "agents" ]; then
  if [ -f '${run}/pid' ]; then printf '[{"pid":%s,"sessionId":"11111111-2222-4333-8444-555555555555","status":"idle"}]' "$(cat '${run}/pid')"; else echo '[]'; fi
  exit 0
fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
echo $$ > '${run}/pid'
printf '%s\\n' "$@" > '${run}/argv'
while IFS= read -r line; do printf '%s\\n' "$line" >> '${run}/submitted'; done
`,
  );
  chmodSync(fake, 0o755);
  writeFileSync(join(userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [dev] } }));

  const { app, page } = await launch(userData, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`, ...GIT_ENV });
  const readRun = (f: string) => {
    try {
      return readFileSync(join(run, f), 'utf8');
    } catch {
      return '';
    }
  };
  const meta = join(dev, 'meta');
  try {
    // Install META…: the folder defaults to <first work folder>/meta, the work folders are prefilled.
    await page.getByTestId('open-settings').click();
    const settings = page.getByTestId('settings');
    await settings.getByTestId('settings-integrations').click();
    await settings.getByTestId('meta-install').click();
    await expect(settings.getByTestId('meta-install-dir')).toHaveValue(meta);
    await expect(settings.getByTestId('meta-install-roots')).toHaveValue(dev);
    await settings.getByTestId('meta-install-confirm').click();
    await expect(settings.getByTestId('meta-install-msg')).toContainText('is the active provider', { timeout: 15_000 });
    expect(existsSync(join(meta, 'scripts', 'provider.py'))).toBe(true);
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: meta, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })).toMatch(/^meta: install from Anubis /);
    await expect(settings.getByTestId('provider')).toHaveAttribute('data-state', 'ok');
    await expect(settings.getByTestId('provider-active')).toBeChecked();

    // Import: candidates from the plan folder and the orchestrator repo; nothing ticked at first.
    await settings.getByTestId('meta-install-import').click();
    const dlg = page.getByTestId('import-dialog');
    const abc = dlg.locator('[data-testid=import-row][data-key="ABC-7"]');
    const bil = dlg.locator('[data-testid=import-row][data-key="NOJIRA-orch-billing"]');
    await expect(abc).toBeVisible({ timeout: 15_000 });
    await expect(bil).toBeVisible();
    await expect(dlg.locator('.imp-list')).toHaveAttribute('data-mode', 'provider');
    await expect(dlg.getByTestId('import-confirm')).toBeDisabled();
    await abc.getByTestId('import-check').check();
    await abc.getByRole('combobox').selectOption('candidate');
    await bil.getByTestId('import-check').check();
    await dlg.getByTestId('import-confirm').click();
    await expect(dlg).toHaveCount(0, { timeout: 20_000 });
    expect(readFileSync(join(meta, 'projects', 'ABC-7', 'project.toml'), 'utf8')).toMatch(/status = "candidate"/);
    expect(readFileSync(join(meta, 'projects', 'NOJIRA-orch-billing', 'project.toml'), 'utf8')).toMatch(/status = "running"/);

    // The Projects view comes from META's snapshot; Start on the candidate opens the planner and submits /start.
    await page.getByTestId('view-projects').click();
    await expect(page.getByTestId('projects-panel')).toHaveAttribute('data-mode', 'provider');
    await expect(page.locator('[data-testid=meta-project]')).toHaveCount(2, { timeout: 15_000 });
    const row = page.locator('[data-testid=meta-project][data-key="ABC-7"]');
    await row.locator('.p-row').click();
    await row.getByTestId('project-start').click();
    await expect.poll(() => readRun('argv'), { timeout: 15_000 }).toContain('META');
    await expect(page.getByTestId('tb-title')).toHaveText('META');
    await expect.poll(() => readRun('submitted'), { timeout: 20_000 }).toContain('/start ABC-7');
  } finally {
    try {
      process.kill(Number(readFileSync(join(run, 'pid'), 'utf8').trim()));
    } catch {
      // never started
    }
    await page.waitForTimeout(1500);
    await app.close();
  }
});
