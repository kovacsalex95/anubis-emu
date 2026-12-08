import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const ROOT = resolve(__dirname, '../..');

export function tempDir(prefix: string): string {
  const base = process.env.ANUBIS_TEST_TMP ?? tmpdir();
  return mkdtempSync(join(base, prefix));
}

/**
 * With no work folder the app opens the first-run dialog. Specs that are not about the first run get one work folder
 * (the temp folder) seeded into `state.json`, unless their fixture already has one (or an old `devRoot`).
 */
function seedRoots(userData: string): void {
  const file = join(userData, 'state.json');
  let st: { version: 1; settings?: Record<string, unknown> } & Record<string, unknown> = { version: 1 };
  if (existsSync(file)) st = JSON.parse(readFileSync(file, 'utf8')) as typeof st;
  const settings = st.settings ?? {};
  if (settings.workspaceRoots || settings.devRoot) return;
  st.settings = { ...settings, workspaceRoots: [process.env.ANUBIS_TEST_TMP ?? tmpdir()] };
  mkdirSync(userData, { recursive: true });
  writeFileSync(file, JSON.stringify(st));
}

export async function launch(
  userData: string,
  extraEnv: Record<string, string> = {},
  opts: { firstRun?: boolean } = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  if (!opts.firstRun) seedRoots(userData);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v;
  const app = await electron.launch({
    args: [join(ROOT, 'out/main/index.js')],
    cwd: ROOT,
    env: { ...env, ANUBIS_USER_DATA: userData, ...extraEnv },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** Types into the focused terminal, as a person would. */
export async function typeLine(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

export async function waitForFile(path: string, timeoutMs = 10_000, test: (s: string) => boolean = () => true): Promise<string> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(path)) {
      const s = readFileSync(path, 'utf8');
      if (test(s)) return s;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${path}`);
}

/**
 * A new shell's folder picker (decisions.md "New shells start with a folder picker"): Enter takes the preselected
 * folder (the source shell's live folder, else the workspace's first folder, else home), and the pane turns into the
 * shell.
 */
export async function pickHere(page: Page): Promise<void> {
  const picker = page.getByTestId('folder-picker');
  await expect(picker).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
}

/**
 * New tab is the button under the Sessions header; a new shell is a tab's "+ Shell" row (the shown tab's unless
 * `tabId` is given). Both open a picker, and its preselected folder is taken.
 */
export async function sessionsMenu(page: Page, item: 'new-tab' | 'tab-new-shell', opts: { pick?: boolean; tabId?: string } = {}): Promise<void> {
  if (item === 'new-tab') await page.getByTestId('new-tab').click();
  else await (await tabNewShell(page, opts.tabId)).click();
  if (opts.pick !== false) await pickHere(page);
}

/** A tab's "+ Shell" row in the Sessions tree; without `tabId`, the shown tab's. */
export async function tabNewShell(page: Page, tabId?: string): Promise<Locator> {
  const id = tabId ?? (await page.locator('[data-testid="tab"][aria-current="true"]').getAttribute('data-tab-id'));
  return page.locator(`[data-testid="tab-new-shell"][data-tab-id="${id}"]`);
}

/** New Claude session from the Sessions view's ⋯ menu (the palette and the shortcut open the same dialog). */
export async function openNewSession(page: Page): Promise<void> {
  await page.getByTestId('sessions-more').click();
  await page.getByTestId('more-new-session').click();
}

/** Settings opens from the title bar's menu (the hamburger). */
export async function openSettings(page: Page): Promise<void> {
  await page.getByTestId('app-menu').click();
  await page.getByTestId('menu-settings').click();
}
