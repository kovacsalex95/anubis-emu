import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../e2e/helpers';
import { agents, scratch, shot, waitForSession } from './real';

async function winStatus(page: Page, winId: string): Promise<string | undefined> {
  return page.evaluate(async (id) => (await window.anubis.status.get())[id]?.status, winId);
}

/** Waits for `want`; returns the seconds it took from `t0` (the action that should cause it). */
async function waitStatus(page: Page, winId: string, want: string, t0: number, timeoutS = 120): Promise<number> {
  for (;;) {
    const s = await winStatus(page, winId);
    if (s === want) return (Date.now() - t0) / 1000;
    if (Date.now() - t0 > timeoutS * 1000) throw new Error(`no ${want} after ${timeoutS}s (last: ${s})`);
    await page.waitForTimeout(250);
  }
}

test('real: busy → idle → needs-you → /clear follow → exited, with a notification', async () => {
  const { root, devRoot, repo, shots } = scratch();
  const userData = join(root, `userData-status-${Date.now()}`);
  const { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab').first()).toBeVisible();
  await page.evaluate((d) => window.anubis.settings.set({ workspaceRoots: [d], autoEnter: false, notifications: true }), devRoot);

  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('anubis status');
  await page.getByTestId('ns-mode').selectOption('acceptEdits');
  await page.getByTestId('ns-launch').click();
  await page.waitForTimeout(1500);
  const st = await page.evaluate(() => window.anubis.state.get());
  const win = st.windows.find((w) => w.title === 'anubis status')!;
  expect(await winStatus(page, win.id)).toBe('starting');
  await page.keyboard.press('Enter');
  const agent = await waitForSession(page, win.claude!.sessionId);
  expect(agent).toBeTruthy();
  const times: Record<string, number> = {};
  times.idleAfterStart = await waitStatus(page, win.id, 'idle', Date.now(), 30);
  await page.waitForTimeout(1500);

  // busy, then idle
  await page.keyboard.type('Write the numbers from one to sixty in English words, one per line, nothing else.');
  let t0 = Date.now();
  await page.keyboard.press('Enter');
  times.busy = await waitStatus(page, win.id, 'busy', t0);
  await shot(page, shots, 'status-1-busy');
  t0 = Date.now();
  times.idle = await waitStatus(page, win.id, 'idle', t0);

  // needs-you, with the app unfocused
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.minimize());
  await page.waitForTimeout(500);
  await page.keyboard.type('Use the Bash tool to run exactly this command: python3 -c "print(6*7)"');
  t0 = Date.now();
  await page.keyboard.press('Enter');
  const seen: string[] = [];
  for (let i = 0; i < 240; i++) {
    const s = await winStatus(page, win.id);
    if (s && seen.at(-1) !== s) seen.push(s);
    if (s === 'needs-you') break;
    await page.waitForTimeout(250);
  }
  console.log('statuses while waiting for the permission prompt:', seen.join(' → '));
  console.log('agents during the prompt:', JSON.stringify(agents().find((a) => a.sessionId === win.claude!.sessionId)?.status));
  times.needsYouFromPrompt = (Date.now() - t0) / 1000;
  await shot(page, shots, 'status-2-needs-you');
  expect(seen.at(-1)).toBe('needs-you');
  const badge = await page.getByTestId('tab-badge').textContent();
  expect(badge).toBe('1');
  const logText = readFileSync(join(userData, 'logs', 'anubis.log'), 'utf8');
  expect(logText).toContain('needs-you notification');

  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w?.restore();
    w?.focus();
  });
  await page.waitForTimeout(500);
  await page.locator('[data-testid="term-panel"]').last().click();

  // Approve (the prompt's default "Yes"), then it leaves needs-you.
  t0 = Date.now();
  await page.keyboard.press('Enter');
  times.leftNeedsYou = await (async () => {
    for (;;) {
      const s = await winStatus(page, win.id);
      if (s !== 'needs-you') return (Date.now() - t0) / 1000;
      await page.waitForTimeout(250);
    }
  })();
  await waitStatus(page, win.id, 'idle', Date.now());

  // /clear: the window follows the new session id.
  const before = (await page.evaluate(() => window.anubis.state.get())).windows.find((w) => w.id === win.id)!.claude!.sessionId;
  await page.keyboard.type('/clear');
  await page.waitForTimeout(500);
  t0 = Date.now();
  await page.keyboard.press('Enter');
  let after = before;
  for (let i = 0; i < 60 && after === before; i++) {
    await page.waitForTimeout(500);
    after = (await page.evaluate(() => window.anubis.state.get())).windows.find((w) => w.id === win.id)!.claude!.sessionId;
  }
  times.clearFollow = (Date.now() - t0) / 1000;
  console.log('session id before /clear', before, 'after', after);
  expect(after).not.toBe(before);
  expect(agents().find((a) => a.sessionId === after)).toBeTruthy();

  // exited
  await page.keyboard.type('/exit');
  await page.waitForTimeout(500);
  t0 = Date.now();
  await page.keyboard.press('Enter');
  times.exited = await waitStatus(page, win.id, 'exited', t0, 30);
  await shot(page, shots, 'status-3-exited');
  console.log('seconds to each status:', JSON.stringify(times));
  for (const k of ['busy', 'idle', 'leftNeedsYou', 'exited']) expect(times[k]).toBeLessThanOrEqual(5.5);
  await app.close();
});
