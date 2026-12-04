import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launch } from '../e2e/helpers';
import { scratch, shot, waitForSession } from './real';

/** Which bytes give a newline in Claude Code's prompt box, and does Shift+Enter in the app send them. */
async function winStatus(page: Page, winId: string): Promise<string | undefined> {
  return page.evaluate(async (id) => (await window.anubis.status.get())[id]?.status, winId);
}

async function waitStatus(page: Page, winId: string, want: string, timeoutS = 60): Promise<void> {
  const end = Date.now() + timeoutS * 1000;
  while ((await winStatus(page, winId)) !== want) {
    if (Date.now() > end) throw new Error(`no ${want}`);
    await page.waitForTimeout(250);
  }
}

test('A real: Shift+Enter gives a newline in a Claude prompt box', async () => {
  const { root, devRoot, repo, shots } = scratch();
  const { app, page } = await launch(join(root, `userData-a-${Date.now()}`));
  await expect(page.getByTestId('win-tab').first()).toBeVisible();
  await page.evaluate((d) => window.anubis.settings.set({ workspaceRoots: [d], autoEnter: false, notifications: false }), devRoot);
  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('anubis shift-enter');
  await page.getByTestId('ns-mode').selectOption('plan');
  await page.getByTestId('ns-launch').click();
  await page.waitForTimeout(1500);
  const win = (await page.evaluate(() => window.anubis.state.get())).windows.find((w) => w.title === 'anubis shift-enter')!;
  await page.keyboard.press('Enter');
  expect(await waitForSession(page, win.claude!.sessionId)).toBeTruthy();
  await waitStatus(page, win.id, 'idle', 30);
  await page.waitForTimeout(1500);

  const results: Record<string, string> = {};
  const attempt = async (name: string, send: () => Promise<void>) => {
    await page.keyboard.type(`${name} one`);
    await send();
    await page.keyboard.type(`${name} two`);
    await page.waitForTimeout(4000);
    await shot(page, shots, `a-shiftenter-${name}`);
    results[name] = (await winStatus(page, win.id)) ?? '?';
    // clear the prompt box (Ctrl+C with text in it clears; a submitted turn is interrupted)
    await page.evaluate((id) => window.anubis.pty.input(id, '\x03'), win.id);
    await page.waitForTimeout(1500);
    await waitStatus(page, win.id, 'idle', 30);
  };
  await attempt('esccr', () => page.evaluate((id) => window.anubis.pty.input(id, '\x1b\r'), win.id));
  await attempt('csiu', () => page.evaluate((id) => window.anubis.pty.input(id, '\x1b[13;2u'), win.id));
  await attempt('key', () => page.keyboard.press('Shift+Enter'));
  console.log('status 4 s after each attempt (idle = not submitted):', JSON.stringify(results));

  await page.keyboard.type('/exit');
  await page.keyboard.press('Enter');
  await waitStatus(page, win.id, 'exited', 30).catch(() => undefined);
  await app.close();
});
