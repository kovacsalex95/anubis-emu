import { expect, test, type Page } from '@playwright/test';
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, tempDir } from './helpers';

/**
 * A workspace follows its projects' new orchestrators. Two workspaces hold the fixture provider's `FIX-2`; when its
 * snapshot gains `FIX-2 · orch web`, both get a tab for it, which shows its Start until its window exists; Start
 * there opens the window in that tab (the provider answers with a launch file). A restart duplicates nothing.
 * Removing the project from one workspace stops it following there. A fake `claude` on PATH stands in for Claude.
 */

type Saved = { tabs: { id: string; title: string; workspaceId: string; orchestrator?: string }[]; windows: { id: string; tabId: string; title: string }[]; workspaces: { id: string; order?: number; items: { projects: string[] } }[] };

function setup() {
  const dir = tempDir('anubis-follow-orch-');
  const home = join(dir, 'home');
  const dev = join(dir, 'dev');
  const repo = join(dev, 'demo-app');
  const userData = join(dir, 'userData');
  const bin = join(dir, 'bin');
  const prov = join(dir, 'provider');
  for (const d of [home, join(repo, '.git'), userData, bin]) mkdirSync(d, { recursive: true });
  cpSync(resolve(__dirname, '../fixtures/provider'), prov, { recursive: true });
  // A labelled start answers with a launch file for that orchestrator, in the demo repository.
  writeFileSync(join(prov, 'launch-cwd'), repo);
  const fake = join(bin, 'claude');
  writeFileSync(fake, `#!/bin/sh\nif [ "$1" = "agents" ]; then echo '[]'; exit 0; fi\nif [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi\nwhile IFS= read -r line; do :; done\n`);
  chmodSync(fake, 0o755);
  writeFileSync(join(userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [dev], autoEnter: false } }));
  const saved = (): Saved => JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  return { userData, prov, saved, env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` } };
}

async function trustFixture(page: Page, prov: string): Promise<void> {
  await page.getByTestId('open-settings').click();
  const settings = page.getByTestId('settings');
  await settings.getByTestId('settings-integrations').click();
  await settings.getByTestId('provider-dir').fill(prov);
  await settings.getByTestId('provider-look').click();
  await settings.getByTestId('provider-trust').click();
  await expect(settings.getByTestId('provider-active')).toBeChecked();
  await settings.getByTestId('settings-close').click();
}

/** The orchestrators each workspace has a tab made for, in the bar's order. */
function barOrder(st: Saved): Saved['workspaces'] {
  return st.workspaces.map((w, i) => ({ w, k: w.order ?? i })).sort((a, b) => a.k - b.k).map((x) => x.w);
}
function followed(st: Saved): string[][] {
  return barOrder(st).map((w) => st.tabs.filter((t) => t.workspaceId === w.id && t.orchestrator).map((t) => t.orchestrator!).sort());
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(700); // the layout save is debounced
}

/** Shows a view (clicking the open one would collapse the sidebar). */
async function show(page: Page, view: 'projects' | 'sessions'): Promise<void> {
  const btn = page.getByTestId(`view-${view}`);
  if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
}

async function refreshProjects(page: Page): Promise<void> {
  await show(page, 'projects');
  await page.getByTestId('projects-refresh').click();
}

test('a workspace follows its project\'s new orchestrators; a window opens in its tab; nothing twice after a restart; removal stops it', async () => {
  const s = setup();
  const row = (page: Page) => page.locator('[data-testid=project][data-key="FIX-2"]');
  let { app, page } = await launch(s.userData, s.env);
  try {
    await trustFixture(page, s.prov);
    await show(page, 'projects');
    await expect(row(page)).toBeVisible();

    // Two new workspaces, each holding FIX-2: each gets a tab per orchestrator it has now.
    for (let i = 0; i < 2; i++) {
      await row(page).locator('.p-row').hover();
      await row(page).getByTestId('row-orchs').click();
      await page.getByTestId('project-add-to-workspace').click();
      await page.getByTestId('add-to-new-workspace').click();
      await expect(page.getByTestId('ws-tab')).toHaveCount(2 + i);
    }
    await settle(page);
    const two = ['FIX-2 · orch', 'FIX-2 · orch api'];
    expect(followed(s.saved())).toEqual([[], two, two]);

    // The snapshot gains `orch web`: both workspaces get its tab, which shows its Start.
    writeFileSync(join(s.prov, 'extra-orchs.json'), JSON.stringify(['FIX-2 · orch web']));
    await refreshProjects(page);
    const three = ['FIX-2 · orch', 'FIX-2 · orch api', 'FIX-2 · orch web'];
    await expect.poll(async () => (await settle(page), followed(s.saved())), { timeout: 10_000 }).toEqual([[], three, three]);

    // The first of the two is shown: its web tab shows the card; Start there opens the window in that tab.
    await page.getByTestId('ws-tab').nth(1).click();
    await show(page, 'sessions');
    const webTab = page.locator('[data-testid="tab"]').filter({ hasText: 'FIX-2 · orch web' });
    await webTab.first().click();
    const card = page.locator('[data-testid="tab-view"]:not(.hidden) [data-testid="project-tab"]');
    await expect(card).toHaveAttribute('data-orchestrator', 'FIX-2 · orch web');
    await expect(card.getByTestId('project-tab-main')).toHaveText('Start orch web');
    await card.getByTestId('project-tab-main').click();
    await expect.poll(async () => (await settle(page), s.saved().windows.filter((w) => w.title === 'FIX-2 · orch web').length), { timeout: 10_000 }).toBe(1);
    const st = s.saved();
    const ws1 = barOrder(st)[1]!.id;
    const win = st.windows.find((w) => w.title === 'FIX-2 · orch web')!;
    const tab = st.tabs.find((t) => t.id === win.tabId)!;
    expect(tab).toMatchObject({ workspaceId: ws1, orchestrator: 'FIX-2 · orch web' });
    // Still one web tab per workspace.
    expect(followed(st)).toEqual([[], three, three]);
  } finally {
    await app.close();
  }

  // A restart: the same tabs, none made twice.
  ({ app, page } = await launch(s.userData, s.env));
  try {
    await refreshProjects(page);
    await expect(row(page)).toBeVisible();
    await settle(page);
    const three = ['FIX-2 · orch', 'FIX-2 · orch api', 'FIX-2 · orch web'];
    expect(followed(s.saved())).toEqual([[], three, three]);

    // The second workspace lets FIX-2 go: only the first follows `orch db`. No tab was closed.
    await page.getByTestId('ws-tab').nth(2).click();
    await show(page, 'sessions');
    await page.getByTestId('ws-tab').nth(2).click({ button: 'right' });
    await page.getByTestId('ws-items').click();
    const proj = page.locator('[data-testid="wi-project"][data-key="FIX-2"]');
    await proj.locator('input').uncheck();
    await expect(proj).not.toHaveAttribute('data-chosen');
    await page.getByTestId('wi-done').click();
    writeFileSync(join(s.prov, 'extra-orchs.json'), JSON.stringify(['FIX-2 · orch web', 'FIX-2 · orch db']));
    await refreshProjects(page);
    const four = ['FIX-2 · orch', 'FIX-2 · orch api', 'FIX-2 · orch db', 'FIX-2 · orch web'];
    await expect.poll(async () => (await settle(page), followed(s.saved())), { timeout: 10_000 }).toEqual([[], four, three]);
  } finally {
    await app.close();
  }
});
