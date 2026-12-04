import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, tempDir } from './helpers';

/**
 * A build made with the example distribution (`pnpm test:e2e:distribution` builds it). The plain e2e round builds the
 * app without one, and this spec skips there.
 */
const resolved = join(ROOT, 'out', 'distribution', 'resolved.json');
const built = existsSync(resolved) ? (JSON.parse(readFileSync(resolved, 'utf8')) as { name: string }) : null;

test.skip(built?.name !== 'example-dev', 'needs a build with examples/distribution (pnpm test:e2e:distribution)');

test('distribution: its title, presets, about line, data folders and a bundled provider', async () => {
  const dir = tempDir('anubis-distribution-');
  const home = join(dir, 'home');
  const userData = join(dir, 'userData');
  mkdirSync(join(home, 'dev'), { recursive: true });
  // A fresh profile: the preset's ~/dev (it exists in this HOME) is the work folder, so there is no first-run dialog.
  const { app, page } = await launch(userData, { HOME: home, XDG_DATA_HOME: '', XDG_STATE_HOME: '' }, { firstRun: true });
  try {
    await expect(page).toHaveTitle('Example Dev');
    expect(await app.evaluate(({ app: a }) => a.getName())).toBe('example-dev');
    await expect(page.getByTestId('first-run')).toHaveCount(0);

    await page.getByTestId('open-settings').click();
    const settings = page.getByTestId('settings');
    await expect(settings.getByTestId('about-line')).toContainText("Example Co's build of Anubis");
    await expect(settings.getByTestId('about-help')).toHaveText('Help');

    await settings.getByTestId('settings-integrations').click();
    // The hook and its events log use the distribution's data folder name.
    await expect(settings.getByTestId('hook')).toContainText(join(home, '.local', 'state', 'example-dev', 'events'));
    const prov = settings.getByTestId('provider');
    await expect(prov).toContainText('Hello');
    await expect(prov).toHaveAttribute('data-state', 'ok');
    await expect(prov.getByTestId('provider-bundled')).toBeVisible();
    await expect(prov.getByTestId('provider-remove')).toHaveCount(0);

    await settings.getByTestId('settings-jira').click();
    await expect(settings.getByTestId('jira-site')).toHaveValue('your-site.atlassian.net');

    // The preset was written into the new profile, where stored values win from now on.
    await expect
      .poll(() => {
        try {
          return (JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8')) as { settings: { workspaceRoots: string[] } }).settings.workspaceRoots;
        } catch {
          return null;
        }
      })
      .toEqual([join(home, 'dev')]);
  } finally {
    await app.close();
  }
});
