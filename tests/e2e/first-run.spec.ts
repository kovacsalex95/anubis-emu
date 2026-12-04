import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';

/** A fresh profile with nothing else installed. HOME (and the XDG folders) are a scratch folder, never the real one. */
test('fresh profile: no META, no Jira, asks for work folders; the hook installs in a scratch HOME', async () => {
  const dir = tempDir('anubis-first-run-');
  const home = join(dir, 'home');
  const userData = join(dir, 'userData');
  mkdirSync(join(home, 'dev', 'repo-a', '.git'), { recursive: true });
  mkdirSync(join(home, 'work', 'repo-b', '.git'), { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  const others = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other', timeout: 5 }] }] }, theme: 'dark' };
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(others, null, 2));
  mkdirSync(userData);

  const xdg = { XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state') };
  const { app, page } = await launch(userData, { HOME: home, ...xdg }, { firstRun: true });
  try {
    // First run: ~/dev is proposed.
    const first = page.getByTestId('first-run');
    await expect(first).toBeVisible();
    await expect(first.getByTestId('root-item')).toHaveText([join(home, 'dev')]);
    await first.getByTestId('root-input').fill(join(home, 'work'));
    await first.getByTestId('root-add').click();
    await expect(first.getByTestId('root-item')).toHaveCount(2);
    await first.getByTestId('first-run-save').click();
    await expect(first).toHaveCount(0);

    // Nothing says META; Jira has no site.
    await expect(page.getByTestId('sb-meta')).toHaveCount(0);
    const settings = await page.evaluate(() => window.anubis.settings.get());
    expect(settings.workspaceRoots).toEqual([join(home, 'dev'), join(home, 'work')]);
    expect(settings.metaRoot).toBe('');
    expect(settings.jira.site).toBe('');

    // Repos from both roots, grouped.
    expect(await page.evaluate(() => window.anubis.repos.list())).toEqual([
      { root: join(home, 'dev'), repos: [{ path: join(home, 'dev', 'repo-a'), branch: null }] },
      { root: join(home, 'work'), repos: [{ path: join(home, 'work', 'repo-b'), branch: null }] },
    ]);
    await page.getByTestId('open-new-session').click();
    await expect(page.locator('[data-testid=ns-repo] option')).toHaveCount(2);
    await page.getByTestId('ns-filter').fill('repo-b');
    await expect(page.getByTestId('ns-repo')).toHaveValue(join(home, 'work', 'repo-b'));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('new-session')).toHaveCount(0);

    // Settings → Integrations: the diff first, then the write.
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-integrations').click();
    await expect(page.getByTestId('hook-state')).toContainText('not installed');
    await page.getByTestId('hook-install').click();
    await expect(page.getByTestId('hook-diff')).toContainText('anubis-events.py');
    expect(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))).toEqual(others); // nothing yet
    await page.getByTestId('hook-confirm').click();
    await expect(page.getByTestId('hook-msg')).toContainText('Installed');
    await expect(page.getByTestId('hook-state')).toContainText('installed');
    const after = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')) as { theme: string; hooks: Record<string, { hooks: { command: string }[] }[]> };
    expect(after.theme).toBe('dark');
    expect(Object.keys(after.hooks).sort()).toEqual(['Notification', 'SessionEnd', 'SessionStart', 'Stop']);
    expect(after.hooks.Stop![0]).toEqual(others.hooks.Stop[0]);
    expect(after.hooks.Stop![1]!.hooks[0]!.command).toContain(join(home, '.local', 'state', 'anubis-emu', 'events'));
    expect(existsSync(join(home, '.claude', 'settings.json.anubis-bak'))).toBe(true);
    expect(existsSync(join(home, '.local', 'share', 'anubis-emu', 'hooks', 'anubis-events.py'))).toBe(true);
  } finally {
    await app.close();
  }
});
