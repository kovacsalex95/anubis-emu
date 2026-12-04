import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';

/**
 * Without a token: the panel says Jira is not set up and links to Settings; the page's view of the
 * settings carries no secret. (Storing a token here would create an entry in the user's wallet: the real
 * token check is the user's, in the app.)
 */
test('Jira panel unconfigured; Settings shows the Jira section and the secret store', async () => {
  const dir = tempDir('anubis-jira-');
  const { app, page } = await launch(join(dir, 'userData'));
  await page.getByTestId('view-jira').click();
  await expect(page.getByTestId('jira-error')).toContainText('Jira is not set up');
  await page.getByTestId('jira-error').getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('jira-settings')).toBeVisible();
  const st = await page.evaluate(() => window.anubis.jira.status());
  console.log('safeStorage backend:', st.backend, 'canStore:', st.canStore);
  expect(Object.keys(st).sort()).toEqual(['backend', 'baseUrlMode', 'canStore', 'cloudId', 'email', 'site', 'tokenConfigured']);
  // A bad site is refused by main, not stored.
  await page.getByTestId('jira-site').fill('https://evil.example.com/x');
  await page.getByTestId('jira-save').click();
  await expect(page.getByText('Not saved: the site must look like')).toBeVisible();
  // A fresh profile is set for a scoped token, with the create-token link and its scopes.
  await expect(page.getByTestId('jira-mode')).toHaveValue('gateway');
  await expect(page.getByText('read:jira-work and read:jira-user')).toBeVisible();
  await expect(page.getByTestId('jira-deprecated')).toHaveCount(0);
  await page.getByTestId('jira-site').fill('https://your-site.atlassian.net/jira/your-work');
  await page.getByTestId('jira-email').fill('someone@example.com');
  // Filled by hand here so the test makes no network call (discovery itself: tests/unit/jira.test.ts).
  await page.getByTestId('jira-cloudid').fill('0b1c2d3e-1111-4222-8333-444455556666');
  await page.getByTestId('jira-save').click();
  await expect(page.getByTestId('jira-msg')).toHaveText('Saved.');
  expect(await page.evaluate(() => window.anubis.jira.status())).toMatchObject({ site: 'your-site.atlassian.net', baseUrlMode: 'gateway', cloudId: '0b1c2d3e-1111-4222-8333-444455556666' });
  // A classic setting shows the deprecation note and the one-click switch.
  await page.getByTestId('jira-mode').selectOption('site');
  await page.getByTestId('jira-save').click();
  await expect(page.getByTestId('jira-deprecated')).toContainText('phasing out');
  await page.getByTestId('jira-switch').click();
  await expect(page.getByTestId('jira-mode')).toHaveValue('gateway');
  await expect(page.getByTestId('jira-cloudid')).toHaveValue('0b1c2d3e-1111-4222-8333-444455556666');
  const pub = JSON.stringify(await page.evaluate(() => window.anubis.state.get()));
  expect(pub).not.toContain('secrets');
  await app.close();
});
