import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { busyClaudeProfile, launch, startBusySession, tempDir } from './helpers';

/**
 * A Linux logout or shutdown (decisions.md "Close hides, Quit quits"): the desktop closes the window, which only hides
 * it, then sends SIGTERM (or SIGHUP). The app must quit at once, with no question even while a session is busy, and
 * still save state.json and end the shells, as a normal quit does.
 */

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
  test(`${signal} quits with a busy session and no question, saving state and ending the shells`, async () => {
    const profile = busyClaudeProfile(tempDir('anubis-session-end-'));
    const { app, page } = await launch(profile.userData, { ANUBIS_TRAY: 'yes', ...profile.env });
    try {
      const winId = await startBusySession(page);
      // The question, if it came, would never be answered: the app would hang and the test time out.
      await app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { asked: number };
        g.asked = 0;
        dialog.showMessageBox = (() => {
          g.asked++;
          return new Promise(() => {});
        }) as unknown as typeof dialog.showMessageBox;
      });
      // The desktop closes the window first: it hides, and the app keeps running.
      await page.getByTestId('win-close').click();
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);

      // Every write so far is done; take the file away, so the one found afterwards is the quit's.
      const stateFile = join(profile.userData, 'state.json');
      await expect.poll(() => existsSync(stateFile)).toBe(true);
      unlinkSync(stateFile);
      const claudePid = Number(readFileSync(profile.pidFile, 'utf8').trim());
      expect(alive(claudePid)).toBe(true);

      const exited = new Promise<number | null>((resolve) => app.process().once('exit', (code) => resolve(code)));
      process.kill(app.process().pid!, signal);
      expect(await exited).toBe(0);

      const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { windows: { id: string }[] };
      expect(saved.windows.map((w) => w.id)).toContain(winId);
      const logLines = readFileSync(join(profile.userData, 'logs', 'anubis.log'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { message: string; reason?: string });
      expect(logLines.filter((l) => l.message === 'session end').map((l) => l.reason)).toEqual([signal]);
      expect(logLines.some((l) => l.message === 'quit asked')).toBe(false);
      expect(logLines.some((l) => l.message === 'app quit')).toBe(true);
      // The shells ended, and the session in one with them.
      await expect.poll(() => alive(claudePid), { timeout: 10_000 }).toBe(false);
    } finally {
      profile.cleanUp();
      if (app.process().exitCode === null && app.process().signalCode === null) await app.close().catch(() => undefined);
    }
  });
}
