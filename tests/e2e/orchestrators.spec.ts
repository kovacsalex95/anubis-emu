import { expect, test, type Locator, type Page } from '@playwright/test';
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, tempDir } from './helpers';

/**
 * One kind of project, several orchestrators. A built-in project and a provider's look the same (same row, same
 * main button, same menu); a provider project with two orchestrators lists both, and in the Sessions tree each
 * worker sits under the orchestrator that launched it (or the first one); "New orchestrator…" types
 * `/start <KEY> <label>` into the provider's planner, and on a built-in project opens New session as
 * `<KEY> · orch <label>`. A fake `claude` on PATH records the planner's submitted lines and reports it idle.
 */

function setup(prefix: string) {
  const dir = tempDir(prefix);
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
  const readRun = (f: string) => {
    try {
      return readFileSync(join(run, f), 'utf8');
    } catch {
      return '';
    }
  };
  const stop = () => {
    try {
      process.kill(Number(readFileSync(join(run, 'pid'), 'utf8').trim()));
    } catch {
      // never started
    }
  };
  return { dir, home, dev, userData, bin, run, prov, readRun, stop, env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` } };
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

/** What a row is made of: its parts in order, by test id or class, without the data. */
async function shape(row: Locator): Promise<string[]> {
  return row.evaluate((el) =>
    [...el.querySelectorAll('.p-row [data-testid], .p-row .key-tag, .p-row .row-name')]
      .map((e) => (e as HTMLElement).dataset.testid ?? (e.classList.contains('key-tag') ? 'key' : 'name'))
      .filter((t) => t !== 'project-age'),
  );
}

/** Types a `claude -n "<name>"` line into a new window (not run: the session name is what counts); its window id. */
async function openSession(page: Page, repo: string, name: string): Promise<string> {
  const ids = () => page.locator('[data-testid="session-win"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-win-id')!));
  const before = new Set(await ids());
  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill(name);
  await page.getByTestId('ns-launch').click();
  await expect(page.getByTestId('new-session')).toHaveCount(0);
  await expect.poll(async () => (await ids()).filter((id) => !before.has(id)).length).toBe(1);
  return (await ids()).find((id) => !before.has(id))!;
}

test('a built-in and a provider project look the same; New orchestrator… on a built-in one prefills `<KEY> · orch <label>`', async () => {
  const s = setup('anubis-orch-same-');
  writeFileSync(join(s.userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [s.dev], autoEnter: false } }));
  writeFileSync(
    join(s.userData, 'projects.json'),
    JSON.stringify({ version: 1, projects: [{ key: 'NOJIRA-demo', title: 'Demo', repos: [join(s.dev, 'demo-app')], status: 'active', createdAt: '2026-12-01T10:00:00.000Z' }] }),
  );
  const { app, page } = await launch(s.userData, s.env);
  try {
    await page.getByTestId('view-projects').click();
    await expect(page.getByTestId('projects-panel')).toHaveAttribute('data-mode', 'builtin');
    const own = page.locator('[data-testid=project][data-key="NOJIRA-demo"]');
    await expect(own).toHaveAttribute('data-source', 'builtin');
    const ownShape = await shape(own);
    expect(ownShape).toEqual(['key', 'project-status', 'name', 'row-start', 'row-orchs']);
    await own.locator('.p-row').click();
    await expect(own.getByTestId('project-detail')).toBeVisible();
    const ownButtons = await own.locator('.p-detail .p-btns button').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-testid')));

    // New orchestrator… from the main button's menu: a label, then New session prefilled with the labelled name.
    await own.locator('.p-row').hover();
    await own.getByTestId('row-orchs').click();
    const items = page.getByRole('menuitem');
    await expect(items).toHaveText(['Start orch', 'New orchestrator…', 'New session (no orchestrator)…', 'Add to workspace…']);
    await page.getByTestId('orch-new').click();
    await own.getByTestId('new-orch-label').fill('API x');
    await expect(own.getByTestId('new-orch-start')).toBeDisabled();
    await own.getByTestId('new-orch-label').fill('api');
    await own.getByTestId('new-orch-start').click();
    const ns = page.getByTestId('new-session');
    await expect(ns.getByTestId('ns-name')).toHaveValue('NOJIRA-demo · orch api');
    await expect(ns.getByTestId('ns-repo')).toHaveValue(join(s.dev, 'demo-app'));
    await page.keyboard.press('Escape');
    await expect(ns).toHaveCount(0);

    // The provider's project of the same state (not started): the same row, the same kind of buttons.
    await trustFixture(page, s.prov);
    await expect(page.getByTestId('projects-panel')).toHaveAttribute('data-mode', 'provider');
    const theirs = page.locator('[data-testid=project][data-key="FIX-1"]');
    await expect(theirs).toHaveAttribute('data-source', 'provider');
    expect(await shape(theirs)).toEqual(ownShape);
    await theirs.locator('.p-row').click();
    const theirButtons = await theirs.locator('.p-detail .p-btns button').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-testid')));
    // The same actions, minus what the fixture cannot do (archive), what only the built-in store does, and Park
    // (a provider's project is parked only when it is reassigned).
    expect(theirButtons).toEqual(ownButtons.filter((b) => !['project-parked', 'project-archived', 'project-edit', 'project-delete'].includes(b!)));
    expect(theirButtons).toEqual(['project-start', 'project-done']);

    // A raw session, with no orchestrator and no round trip to the provider: New session as `<KEY> · main`.
    await theirs.locator('.p-row').hover();
    await theirs.getByTestId('row-orchs').click();
    await page.getByTestId('orch-raw').click();
    await expect(ns.getByTestId('ns-name')).toHaveValue('FIX-1 · main');
    await page.keyboard.press('Escape');
    await expect(ns).toHaveCount(0);
    expect(s.readRun('../provider/actions.log')).toBe('');
  } finally {
    s.stop();
    await app.close();
  }
});

test('two orchestrators: both listed, workers under the right one; New orchestrator… types `/start <KEY> <label>`', async () => {
  const s = setup('anubis-orch-two-');
  const repo = join(s.dev, 'demo-app');
  writeFileSync(join(s.userData, 'state.json'), JSON.stringify({ version: 1, settings: { workspaceRoots: [s.dev], autoEnter: false } }));
  const { app, page } = await launch(s.userData, s.env);
  try {
    await trustFixture(page, s.prov);
    await page.getByTestId('view-projects').click();
    const row = page.locator('[data-testid=project][data-key="FIX-2"]');
    await row.locator('.p-row').click();
    await expect(row.getByTestId('project-orchs')).toHaveText(/FIX-2 · orch \(not open\) · FIX-2 · orch api \(not open\)/);

    // The Sessions tree: both orchestrators (typed, not run: the session name is what counts) and two workers.
    await page.getByTestId('view-sessions').click();
    const api = await openSession(page, repo, 'FIX-2 · orch api');
    const main = await openSession(page, repo, 'FIX-2 · orch');
    const w1 = await openSession(page, repo, 'FIX-2 · w 1');
    const w2 = await openSession(page, repo, 'FIX-2 · w 2');
    // w 1 was launched by the api orchestrator (its parent link); w 2 has none, so it goes under the first one.
    const w1Node = page.locator(`[data-testid="session-win"][data-win-id="${w1}"]`);
    await w1Node.hover();
    await w1Node.getByTestId('win-more').click();
    await page.getByRole('menuitem', { name: /Set parent: .*orch api/ }).click();
    const node = (id: string) => page.locator(`[data-testid="session-win"][data-win-id="${id}"]`);
    await expect(node(main)).toHaveAttribute('aria-level', '2');
    await expect(node(api)).toHaveAttribute('aria-level', '2');
    await expect(node(w1)).toHaveAttribute('aria-level', '3');
    await expect(node(w2)).toHaveAttribute('aria-level', '3');
    // Tree order: the unlabelled orchestrator first, each followed by its own worker.
    const order = await page.locator('[role="tree"] [data-testid="session-win"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-win-id')));
    expect(order.filter((id) => [main, api, w1, w2].includes(id!))).toEqual([main, w2, api, w1]);

    // The row's menu lists both (open now), and its main button targets the first.
    await page.getByTestId('view-projects').click();
    if ((await row.getByTestId('project-detail').count()) === 0) await row.locator('.p-row').click();
    await expect(row.getByTestId('project-orchs')).toContainText('FIX-2 · orch api');
    await expect(row.getByTestId('project-orchs')).not.toContainText('not open');
    await row.locator('.p-row').hover();
    await row.getByTestId('row-orchs').click();
    await expect(page.getByTestId('orch-item')).toHaveCount(2);
    await expect(page.getByTestId('orch-item').first()).toContainText(/orch$/);
    await expect(page.getByTestId('orch-item').nth(1)).toContainText('orch api');

    // New orchestrator…: the provider answers `type /start FIX-2 web`; Anubis opens its planner and submits it there.
    await page.getByTestId('orch-new').click();
    await row.getByTestId('new-orch-label').fill('api');
    await expect(row.getByTestId('new-orch-start')).toBeDisabled(); // taken
    await row.getByTestId('new-orch-label').fill('web');
    await row.getByTestId('new-orch-start').click();
    await expect.poll(() => s.readRun('argv'), { timeout: 15_000 }).toContain('Fixture planner');
    await expect.poll(() => s.readRun('submitted'), { timeout: 20_000 }).toContain('/start FIX-2 web');
    const log = readFileSync(join(s.prov, 'actions.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log.at(-1)).toEqual({ action: 'start', key: 'FIX-2', args: { label: 'web' } });
  } finally {
    s.stop();
    await page.waitForTimeout(1500);
    await app.close();
  }
});
