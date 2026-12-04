import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch } from '../e2e/helpers';
import { agents, scratch, shot } from './real';

/**
 * A probe of the native background option: `claude --bg` + `claude attach` in an Anubis window.
 * Exploratory: it logs what it sees, and asserts only what the verdict rests on.
 * Run on purpose only: `pnpm test:real tests/real/s1.spec.ts`. It stops and removes its session at the end.
 */

async function shellWin(page: Page): Promise<string> {
  const st = await page.evaluate(() => window.anubis.state.get());
  return st.windows[0]!.id;
}

async function typeIn(page: Page, winId: string, text: string, enter = true): Promise<void> {
  await page.locator(`[data-testid="term-panel"][data-win-id="${winId}"]`).click();
  await page.keyboard.type(text);
  if (enter) await page.keyboard.press('Enter');
}

async function winStatus(page: Page, winId: string): Promise<string | undefined> {
  return page.evaluate(async (id) => (await window.anubis.status.get())[id]?.status, winId);
}

async function quitApp(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: a }) => a.quit());
  await closed;
}

test('probe: claude --bg + claude attach inside an Anubis window', async () => {
  const { root, devRoot, repo, shots } = scratch();
  const userData = join(root, `userData-bg-probe-${Date.now()}`);
  const sid = randomUUID();
  const notes: Record<string, unknown> = {};
  let { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab').first()).toBeVisible();
  await page.evaluate((d) => window.anubis.settings.set({ workspaceRoots: [d], notifications: false }), devRoot);
  let winId = await shellWin(page);
  await page.waitForTimeout(1000);

  try {
    // 1. Does --bg accept --session-id?
    await typeIn(page, winId, `cd '${repo}' && claude --bg --session-id ${sid} -n 'bg probe'`);
    let entry;
    for (let i = 0; i < 30 && !entry; i++) {
      await page.waitForTimeout(1000);
      entry = agents().find((a) => a.name === 'bg probe');
    }
    await shot(page, shots, 'bg-probe-1-bg-started');
    notes.bgEntry = entry;
    notes.bgAcceptsSessionId = entry?.sessionId === sid;
    expect(entry).toBeTruthy();

    // 2. Attach in the window; what does the app's status see?
    await typeIn(page, winId, `claude attach 'bg probe'`);
    await page.waitForTimeout(6000);
    await shot(page, shots, 'bg-probe-2-attached');
    notes.statusWhileAttached = await winStatus(page, winId);
    await page.keyboard.type('Reply with the single word: pong');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(12_000);
    await shot(page, shots, 'bg-probe-3-after-turn');
    notes.statusAfterTurn = await winStatus(page, winId);
    notes.agentsAfterTurn = agents().find((a) => a.name === 'bg probe');

    // 3. Quit the app with attach open: does the background session survive?
    await quitApp(app);
    await page.waitForTimeout(0).catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
    notes.survivesAppQuit = agents().find((a) => a.name === 'bg probe');

    // 4. Restart and re-attach: is the conversation back, and is there scrollback?
    ({ app, page } = await launch(userData));
    await expect(page.getByTestId('win-tab').first()).toBeVisible();
    winId = await shellWin(page);
    await page.waitForTimeout(1000);
    await typeIn(page, winId, `cd '${repo}' && claude attach 'bg probe'`);
    await page.waitForTimeout(6000);
    await shot(page, shots, 'bg-probe-4-reattached');
    // Wheel up over the terminal: does xterm.js scroll back past the attach screen?
    await page.locator(`[data-testid="term-panel"][data-win-id="${winId}"]`).hover();
    await page.mouse.wheel(0, -2000);
    await page.waitForTimeout(800);
    await shot(page, shots, 'bg-probe-5-wheel-up');
    // Ctrl+Z drops back to the shell (attach's own help); the session keeps running.
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(2000);
    await shot(page, shots, 'bg-probe-6-detached');
    notes.afterDetach = agents().find((a) => a.name === 'bg probe');
  } finally {
    console.log('probe notes:', JSON.stringify(notes, null, 1));
    const e = agents().find((a) => a.name === 'bg probe');
    const id = e ? ((e as unknown as { id?: string }).id ?? e.sessionId) : sid;
    for (const cmd of [['stop', id], ['rm', id]]) {
      try {
        console.log(`claude ${cmd.join(' ')}:`, execFileSync('claude', cmd, { encoding: 'utf8', timeout: 20_000 }).trim());
      } catch (err) {
        console.log(`claude ${cmd.join(' ')} failed:`, String(err).slice(0, 300));
      }
    }
    console.log('left in agents:', JSON.stringify(agents().filter((a) => a.name === 'bg probe')));
    await quitApp(app).catch(() => {});
  }
});
