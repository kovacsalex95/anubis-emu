import { expect, test } from '@playwright/test';
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, tempDir } from './helpers';

/**
 * The provider host end to end with the fixture provider (outside the work folders, as a real one may be).
 * Settings → Providers shows the commands and patterns and trusts it; the Projects view comes from its snapshot;
 * Start returns a `type` line, Anubis opens a Planner tab with `claude -n "Fixture planner"` in the provider
 * folder, waits for it to be idle, types `/start FIX-1` and submits it. A fake `claude` on PATH stands in for Claude
 * Code: it records its argv and every submitted line, and `claude agents --json` reports it idle.
 */
test('provider: trust in Settings, projects from its snapshot, Start types into an auto-opened Planner and submits', async () => {
  const dir = tempDir('anubis-provider-');
  const home = join(dir, 'home');
  const dev = join(dir, 'dev');
  const userData = join(dir, 'userData');
  const bin = join(dir, 'bin');
  const run = join(dir, 'run');
  const prov = join(dir, 'provider');
  for (const d of [home, join(dev, 'demo-app', '.git'), userData, bin, run]) mkdirSync(d, { recursive: true });
  cpSync(resolve(__dirname, '../fixtures/provider'), prov, { recursive: true });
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

  const { app, page } = await launch(userData, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` });
  const readRun = (f: string) => {
    try {
      return readFileSync(join(run, f), 'utf8');
    } catch {
      return '';
    }
  };
  try {
    // Settings → Providers: the preview shows the exact commands and patterns; nothing runs before Trust.
    await page.getByTestId('open-settings').click();
    const settings = page.getByTestId('settings');
    await settings.getByTestId('settings-integrations').click();
    await settings.getByTestId('provider-dir').fill(prov);
    await settings.getByTestId('provider-look').click();
    await expect(settings.getByTestId('provider-commands')).toContainText('"scripts/provider.py","snapshot"');
    await expect(settings.getByTestId('provider-patterns')).toContainText('^/next$');
    expect(readRun('../provider/actions.log')).toBe(''); // nothing ran yet
    await settings.getByTestId('provider-trust').click();
    await expect(settings.getByTestId('provider')).toHaveAttribute('data-state', 'ok');
    await expect(settings.getByTestId('provider-active')).toBeChecked();
    await expect(settings.getByTestId('provider-autosubmit')).toBeChecked();
    await settings.getByTestId('settings-close').click();

    // The Projects view comes from the provider's snapshot (the bad key is dropped and reported).
    await page.getByTestId('view-projects').click();
    const panel = page.getByTestId('projects-panel');
    await expect(panel).toHaveAttribute('data-mode', 'provider');
    const row = page.locator('[data-testid=meta-project][data-key="FIX-1"]');
    await expect(row).toBeVisible();
    await expect(page.locator('[data-testid=meta-project]')).toHaveCount(2);
    await expect(page.getByTestId('sb-meta')).toContainText('Fixture');

    // Start: the provider answers `type /start FIX-1`; no planner yet, so Anubis opens one and launches it.
    await row.locator('.p-row').click();
    await expect(row.getByTestId('project-archived')).toHaveCount(0); // not in the fixture's capabilities
    await row.getByTestId('project-start').click();
    await expect.poll(() => readRun('argv'), { timeout: 15_000 }).toContain('Fixture planner');
    await expect(page.getByTestId('tb-title')).toHaveText('Fixture');
    // Once the planner is idle, the line is typed and submitted (autoSubmit on).
    await expect.poll(() => readRun('submitted'), { timeout: 20_000 }).toContain('/start FIX-1');
    expect(readFileSync(join(prov, 'actions.log'), 'utf8')).toContain('"action": "start"');

    // Done is a script action: the provider makes the change, the note shows its message.
    // (the Projects view is still shown: clicking its button again would hide the sidebar)
    const again = page.locator('[data-testid=meta-project][data-key="FIX-1"]');
    if ((await again.getByTestId('meta-detail').count()) === 0) await again.locator('.p-row').click();
    await again.getByTestId('project-done').click();
    await expect(again.getByTestId('meta-note')).toHaveText('FIX-1: done');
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
