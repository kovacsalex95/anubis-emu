import { expect, test } from '@playwright/test';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, pickHere } from './helpers';

/**
 * Built-in projects with no provider (add, Start's prefilled dialog), the toolbar's Running sessions
 * (a click focuses the window), and the refresh feedback. A fake `claude` on PATH stands in for Claude Code: launched,
 * it records its pid and sleeps; `claude agents --json` reports that pid as busy.
 */
test('built-in projects: add, Start prefilled; Running sessions focuses; refresh spins', async () => {
  const dir = tempDir('anubis-projects-');
  const home = join(dir, 'home');
  const dev = join(dir, 'dev');
  const userData = join(dir, 'userData');
  const bin = join(dir, 'bin');
  const run = join(dir, 'run');
  for (const d of [home, join(dev, 'demo-app', '.git'), join(dev, 'other', '.git'), userData, bin, run]) mkdirSync(d, { recursive: true });
  const fake = join(bin, 'claude');
  writeFileSync(
    fake,
    `#!/bin/sh
if [ "$1" = "agents" ]; then
  if [ -f '${run}/pid' ]; then printf '[{"pid":%s,"sessionId":"11111111-2222-4333-8444-555555555555","status":"busy"}]' "$(cat '${run}/pid')"; else echo '[]'; fi
  exit 0
fi
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
echo $$ > '${run}/pid'
printf '%s\\n' "$@" > '${run}/argv'
exec sleep 600
`,
  );
  chmodSync(fake, 0o755);
  writeFileSync(join(userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [dev], autoEnter: true } }));

  const { app, page } = await launch(userData, { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` });
  try {
    // No provider: the built-in list, empty, with + Project and Import….
    await page.getByTestId('view-projects').click();
    const panel = page.getByTestId('projects-panel');
    await expect(panel).toHaveAttribute('data-mode', 'builtin');
    await expect(page.getByTestId('projects-empty')).toBeVisible();

    // Add a project: a slug key becomes NOJIRA-<slug>; one repo checked.
    await page.getByTestId('projects-empty-add').click();
    const form = page.getByTestId('project-dialog');
    await form.getByTestId('pd-title').fill('Demo thing');
    await expect(form.getByTestId('pd-key')).toHaveValue('NOJIRA-demo-thing');
    await form.locator(`[data-testid=pd-repo][data-repo="${join(dev, 'demo-app')}"]`).check();
    await form.getByTestId('pd-save').click();
    await expect(form).toHaveCount(0);
    const row = page.locator('[data-testid=project][data-key="NOJIRA-demo-thing"]');
    await expect(row).toBeVisible();
    const disk = JSON.parse(readFileSync(join(userData, 'projects.json'), 'utf8'));
    expect(disk.projects).toEqual([expect.objectContaining({ key: 'NOJIRA-demo-thing', title: 'Demo thing', repos: [join(dev, 'demo-app')], status: 'active' })]);

    // Start opens the New session dialog, prefilled: the first repo, `<KEY> · main`, a new tab for the key.
    await row.locator('.p-row').click();
    await row.getByTestId('project-start').click();
    const ns = page.getByTestId('new-session');
    await expect(ns).toBeVisible();
    await expect(ns.getByTestId('ns-repo')).toHaveValue(join(dev, 'demo-app'));
    await expect(ns.getByTestId('ns-name')).toHaveValue('NOJIRA-demo-thing · main');
    await ns.getByTestId('ns-launch').click();
    await expect(ns).toHaveCount(0);
    await expect.poll(() => { try { return readFileSync(join(run, 'argv'), 'utf8'); } catch { return ''; } }, { timeout: 15_000 }).toContain('NOJIRA-demo-thing · main');
    await expect(page.getByTestId('tb-title')).toHaveText('NOJIRA-demo-thing');

    // The fake session turns busy: the row's main button becomes Continue, the toolbar counts it.
    await expect(page.getByTestId('tb-running-count')).toHaveText('1', { timeout: 15_000 });
    await expect(row.getByTestId('project-continue')).toBeVisible();

    // Another tab, then Running sessions → the session: its tab comes back and its window is active.
    await page.getByTestId('view-sessions').click();
    await page.getByTestId('new-tab').click();
    await pickHere(page);
    await expect(page.getByTestId('tb-title')).not.toHaveText('NOJIRA-demo-thing');
    await page.getByTestId('tb-running').click();
    const pop = page.getByTestId('tb-running-pop');
    await expect(pop.getByTestId('running-item')).toHaveCount(1);
    await pop.getByTestId('running-filter').fill('nothing-matches');
    await expect(pop.getByTestId('running-item')).toHaveCount(0);
    await pop.getByTestId('running-filter').fill('demo');
    await pop.getByTestId('running-filter').press('Enter');
    await expect(pop).toHaveCount(0);
    await expect(page.getByTestId('tb-title')).toHaveText('NOJIRA-demo-thing');

    // Next lists the running project first (focus).
    await page.getByTestId('tb-next').click();
    await expect(page.getByTestId('next-item').first()).toHaveAttribute('data-key', 'NOJIRA-demo-thing');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tb-next-pop')).toHaveCount(0);

    await page.getByTestId('view-projects').click();
    // Refresh: the icon spins (at least 400 ms) and the time appears.
    await page.getByTestId('projects-refresh').click();
    await expect(page.getByTestId('projects-refresh')).toHaveAttribute('data-spinning', 'true');
    await expect(page.getByTestId('projects-refresh')).not.toHaveAttribute('data-spinning', 'true', { timeout: 3000 });
    await expect(page.getByTestId('projects-refresh-at')).toContainText('updated');

    // Done moves it out of the open groups.
    await row.locator('.p-row').click();
    await row.getByTestId('project-done').click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('toggle-done').click();
    await expect(row).toHaveAttribute('data-status', 'done');
  } finally {
    // A busy session would hold the quit question open: end the fake one first.
    try {
      process.kill(Number(readFileSync(join(run, 'pid'), 'utf8').trim()));
    } catch {
      // never started
    }
    await page.waitForTimeout(2500);
    await app.close();
  }
});
