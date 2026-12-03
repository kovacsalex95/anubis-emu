import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

/** A scratch repo under ANUBIS_REAL_DIR (the build session's scratchpad), never a real project. */
export function scratch(): { root: string; devRoot: string; repo: string; shots: string } {
  const base = process.env.ANUBIS_REAL_DIR;
  if (!base) throw new Error('set ANUBIS_REAL_DIR to a scratch directory');
  const root = realpathSync(base);
  const devRoot = join(root, 'dev');
  const repo = join(devRoot, 'scratch-repo');
  if (!existsSync(join(repo, '.git'))) {
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# scratch\n');
  }
  const shots = join(root, 'shots');
  mkdirSync(shots, { recursive: true });
  return { root, devRoot, repo, shots };
}

export type Agent = { pid: number; sessionId: string; status: string; name?: string; cwd?: string };

/** The documented signal. */
export function agents(): Agent[] {
  return JSON.parse(execFileSync('claude', ['agents', '--json'], { encoding: 'utf8', timeout: 15_000 })) as Agent[];
}

export async function shot(page: Page, dir: string, name: string): Promise<void> {
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

/**
 * Waits for the session to show in `claude agents --json`. A scratch folder Claude Code has not seen
 * shows its trust prompt first (default "No, exit"): if the session has not appeared after a few
 * seconds, choose "Yes, I trust this folder" (Down, Enter): it is this build's own scratch repo.
 */
export async function waitForSession(page: Page, sid: string, timeoutS = 40): Promise<Agent | undefined> {
  let trusted = false;
  for (let i = 0; i < timeoutS; i++) {
    await page.waitForTimeout(1000);
    const a = agents().find((x) => x.sessionId === sid);
    if (a) return a;
    if (i === 5 && !trusted) {
      trusted = true;
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(200);
      await page.keyboard.press('Enter');
    }
  }
  return undefined;
}
