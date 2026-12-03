import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';

test('done and archived hidden until toggled; a reassigned project shows "→ name" under Parked with Park', async () => {
  const dir = realpathSync(tempDir('anubis-views-'));
  const meta = join(dir, 'meta');
  mkdirSync(join(meta, 'scripts'), { recursive: true });
  const projects = {
    'PROJ-1': { key: 'PROJ-1', title: 'Ready one', status: 'ready', since: '2026-12-01' },
    'PROJ-2': { key: 'PROJ-2', title: 'Done one', status: 'done' },
    'PROJ-3': { key: 'PROJ-3', title: 'Archived one', status: 'archived' },
    'PROJ-4': { key: 'PROJ-4', title: 'Handed over', status: 'running', assignee: 'Bob', reassigned: true, needs_you: 'assigned to Bob in Jira, still running here' },
    'PROJ-5': { key: 'PROJ-5', title: 'Quiet parked', status: 'parked' },
    'PROJ-6': { key: 'PROJ-6', title: 'Old wait', status: 'waiting', since: '2026-01-02' },
  };
  writeFileSync(join(meta, 'scripts', 'snap.json'), JSON.stringify({ projects, sessions: [], errors: [] }));
  writeFileSync(join(meta, 'scripts', 'snapshot.py'), `import os\nprint(open(os.path.join(os.path.dirname(__file__), 'snap.json')).read())\n`);

  const { app, page } = await launch(join(dir, 'userData'));
  await page.evaluate((m) => window.anubis.settings.set({ metaRoot: m }), meta);
  await page.reload();
  await page.getByTestId('view-projects').click();

  const row = (key: string) => page.locator(`[data-testid="meta-project"][data-key="${key}"]`);
  await expect(row('PROJ-1')).toBeVisible();
  await expect(row('PROJ-6').getByTestId('meta-age')).toHaveAttribute('data-stale', 'true');

  // Done and archived: hidden until their toggle is on.
  await expect(row('PROJ-2')).toHaveCount(0);
  await expect(row('PROJ-3')).toHaveCount(0);
  await expect(page.getByTestId('toggle-done')).toHaveText('done (1)');
  await page.getByTestId('toggle-done').click();
  await expect(page.getByTestId('group-done').locator(row('PROJ-2'))).toBeVisible();
  await expect(row('PROJ-3')).toHaveCount(0);
  await page.getByTestId('toggle-archived').click();
  await expect(page.getByTestId('group-archived').locator(row('PROJ-3'))).toBeVisible();
  await page.getByTestId('toggle-done').click();
  await expect(row('PROJ-2')).toHaveCount(0);

  // Reassigned: in Parked (shown although Parked is collapsed), first, with "→ name" and Park as the main action.
  const parked = page.getByTestId('group-parked');
  await expect(parked.locator(row('PROJ-4'))).toBeVisible();
  await expect(parked.locator(row('PROJ-5'))).toHaveCount(0); // collapsed
  await expect(row('PROJ-4').getByTestId('meta-reassigned')).toHaveText('→ Bob');
  await expect(row('PROJ-4').getByTestId('meta-reassigned')).toHaveAttribute('title', 'assigned to Bob in Jira; META still says running');
  await parked.getByRole('button', { name: /Parked/ }).click();
  await expect(parked.getByTestId('meta-project')).toHaveCount(2);
  await expect(parked.getByTestId('meta-project').first()).toHaveAttribute('data-key', 'PROJ-4');
  await row('PROJ-4').getByRole('button', { name: /PROJ-4/ }).click();
  const park = row('PROJ-4').getByTestId('project-parked');
  await expect(park).toHaveText('Park');
  await expect(park).toHaveClass(/primary/);
  await park.click(); // META is not running here: it says so, and nothing is typed anywhere
  await expect(row('PROJ-4').getByTestId('meta-note')).toHaveText('META is not running');

  // The toggles are saved in state.json (settings.projects, settings.ui.collapsedGroups).
  await page.waitForTimeout(800);
  const st = JSON.parse(readFileSync(join(dir, 'userData', 'state.json'), 'utf8'));
  expect(st.settings.projects).toEqual({ showDone: false, showArchived: true });
  expect(st.settings.ui.collapsedGroups).toContain('projects:parked');
  await app.close();
});
