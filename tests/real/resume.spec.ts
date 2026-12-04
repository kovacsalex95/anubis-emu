import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launch } from '../e2e/helpers';
import { agents, scratch, shot, waitForSession } from './real';

type Asked = { message: string; detail: string }[];

async function winStatus(page: Page, winId: string): Promise<string | undefined> {
  return page.evaluate(async (id) => (await window.anubis.status.get())[id]?.status, winId);
}

async function waitStatus(page: Page, winId: string, want: string, timeoutS = 60): Promise<void> {
  const end = Date.now() + timeoutS * 1000;
  for (;;) {
    const s = await winStatus(page, winId);
    if (s === want) return;
    if (Date.now() > end) throw new Error(`no ${want} after ${timeoutS}s (last: ${s})`);
    await page.waitForTimeout(250);
  }
}

/**
 * The quit question is a native dialog, which Playwright cannot click. The test replaces
 * `dialog.showMessageBox` in main with one that records the question and answers `answer`
 * (0 = Cancel, 1 = Quit).
 */
async function answerQuit(app: ElectronApplication, answer: 0 | 1): Promise<void> {
  await app.evaluate(({ dialog }, a) => {
    const g = globalThis as unknown as { asked?: { message: string; detail: string }[] };
    g.asked ??= [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = args.find((x) => typeof x === 'object' && x !== null && 'buttons' in x) as unknown as { message: string; detail: string };
      g.asked!.push({ message: opts.message, detail: opts.detail });
      return { response: a, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, answer);
}

async function asked(app: ElectronApplication): Promise<Asked> {
  return app.evaluate(() => (globalThis as unknown as { asked?: Asked }).asked ?? []);
}

test('real: quitting with a busy window asks; after a restart Resume reopens the same session', async () => {
  const { root, devRoot, repo, shots } = scratch();
  const userData = join(root, `userData-resume-${Date.now()}`);
  let { app, page } = await launch(userData);
  await expect(page.getByTestId('win-tab').first()).toBeVisible();
  await page.evaluate((d) => window.anubis.settings.set({ workspaceRoots: [d], autoEnter: false, notifications: false }), devRoot);

  await page.getByTestId('open-new-session').click();
  await page.getByTestId('ns-repo').selectOption(repo);
  await page.getByTestId('ns-name').fill('anubis resume');
  await page.getByTestId('ns-mode').selectOption('acceptEdits');
  await page.getByTestId('ns-launch').click();
  await page.waitForTimeout(1500);
  const win = (await page.evaluate(() => window.anubis.state.get())).windows.find((w) => w.title === 'anubis resume')!;
  const sid = win.claude!.sessionId;
  await page.keyboard.press('Enter');
  const agent = await waitForSession(page, sid);
  expect(agent).toBeTruthy();
  const claudePid = agent!.pid;
  await waitStatus(page, win.id, 'idle', 30);
  await page.waitForTimeout(1000);

  // Busy: a long answer.
  await page.keyboard.type('Write the numbers from one to four hundred in English words, one per line, nothing else.');
  await page.keyboard.press('Enter');
  await waitStatus(page, win.id, 'busy', 30);
  await shot(page, shots, 'resume-1-busy');

  // Closing the main window asks; Cancel keeps everything.
  await answerQuit(app, 0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await page.waitForTimeout(800);
  // Quitting the app (as the desktop session or Ctrl+Q would) asks too.
  await app.evaluate(({ app: a }) => a.quit());
  await page.waitForTimeout(800);
  const q = await asked(app);
  console.log('quit questions:', JSON.stringify(q));
  expect(q.length).toBe(2);
  for (const x of q) expect(x.detail).toContain('anubis resume (busy)');
  expect(await winStatus(page, win.id)).toBe('busy');

  // Quit for real: the shell gets SIGHUP, the claude process ends.
  await answerQuit(app, 1);
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: a }) => a.quit());
  await closed;
  for (let i = 0; i < 20 && agents().some((a) => a.pid === claudePid); i++) await new Promise((r) => setTimeout(r, 500));
  expect(agents().some((a) => a.pid === claudePid)).toBe(false);

  // Restart: the window comes back with Resume; nothing resumed on its own.
  ({ app, page } = await launch(userData));
  await expect(page.getByTestId('resume-bar')).toBeVisible({ timeout: 15_000 });
  // Resume all lives in the tab row's ⋯ menu of the Sessions view.
  await page.getByTestId('tab').first().hover();
  await page.getByTestId('tab-more').first().click();
  await expect(page.getByTestId('resume-all')).toHaveText('Resume all in tab (1)');
  await shot(page, shots, 'resume-2-resume-offered');
  await page.keyboard.press('Escape');
  expect(agents().some((a) => a.sessionId === sid)).toBe(false);

  await page.getByTestId('resume').click();
  await page.waitForTimeout(1500);
  // Typed, not run: Enter is the user's. The line itself is unit-tested (tests/unit/resume.test.ts).
  await shot(page, shots, 'resume-3-resume-typed');
  expect(agents().some((a) => a.sessionId === sid)).toBe(false);
  await page.keyboard.press('Enter');
  const back = await waitForSession(page, sid, 40);
  console.log('agents after resume:', JSON.stringify(agents().filter((a) => a.cwd === repo)));
  expect(back?.sessionId).toBe(sid);
  await expect(page.getByTestId('resume-bar')).toBeHidden({ timeout: 10_000 });
  await shot(page, shots, 'resume-4-resumed');

  await waitStatus(page, win.id, 'idle', 60);
  await page.locator(`[data-testid="term-panel"][data-win-id="${win.id}"]`).click();
  await page.keyboard.type('/exit');
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
  await waitStatus(page, win.id, 'exited', 30);
  await app.close();
});
