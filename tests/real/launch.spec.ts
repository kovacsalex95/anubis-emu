import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch } from '../e2e/helpers';
import { agents, scratch, shot, waitForSession } from './real';

test('real: launch `claude -n "anubis test"` in a scratch repo; Enter is pressed by the person', async () => {
  const { root, devRoot, repo, shots } = scratch();
  const { app, page } = await launch(join(root, `userData-launch-${Date.now()}`));
  await expect(page.getByTestId('win-tab').first()).toBeVisible();
  await page.evaluate((d) => window.anubis.settings.set({ workspaceRoots: [d], autoEnter: false }), devRoot);

  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('anubis test');
  await page.getByTestId('ns-mode').selectOption('default');
  await page.getByTestId('ns-launch').click();
  await page.waitForTimeout(2500);
  await shot(page, shots, 'launch-1-typed-not-run');
  const st = await page.evaluate(() => window.anubis.state.get());
  const win = st.windows.find((w) => w.title === 'anubis test')!;
  const sid = win.claude!.sessionId;
  expect(agents().some((a) => a.sessionId === sid)).toBe(false); // nothing started before Enter

  await page.keyboard.press('Enter'); // the person's Enter
  await waitForSession(page, sid);
  await page.waitForTimeout(3000);
  await shot(page, shots, 'launch-3-running');
  const a = agents().find((x) => x.sessionId === sid);
  console.log('agents entry:', JSON.stringify(a));
  expect(a?.name).toBe('anubis test');

  // Leave Claude Code the way a person does.
  await page.keyboard.type('/exit');
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(3000);
  await shot(page, shots, 'launch-4-exited');
  expect(agents().some((x) => x.sessionId === sid)).toBe(false);
  await app.close();
});
