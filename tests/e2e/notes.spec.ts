import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForFile } from './helpers';

const visibleTab = (page: Page) => page.locator('[data-testid="tab-view"]:not(.hidden)');
const noteRow = (page: Page, name: string) => page.locator('[data-testid="note-row"]').filter({ hasText: name });
const activeWsId = (page: Page) => page.locator('[data-testid="ws-tab"][aria-selected="true"]').getAttribute('data-ws-id');

/** Every console message the page logs that is a CSP refusal ("Refused to …"): there must be none. */
function cspWatch(page: Page): string[] {
  const refused: string[] = [];
  page.on('console', (m: ConsoleMessage) => {
    if (/Refused to/i.test(m.text())) refused.push(m.text());
  });
  return refused;
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(700); // the layout save is debounced
}

/** Opens the Notes view and makes a new scratch note, which is shown in place of the tab. */
async function newScratch(page: Page): Promise<void> {
  if ((await page.getByTestId('notes-panel').count()) === 0) await page.getByTestId('view-notes').click();
  await page.getByTestId('new-scratch').click();
  await expect(page.getByTestId('note-view')).toBeVisible();
  await expect(page.locator('.note-editor .monaco-editor')).toBeVisible();
}

/** Types into the note's editor as text (no key-by-key auto-closing of brackets). */
async function typeInNote(page: Page, text: string): Promise<void> {
  await page.locator('.note-editor .view-lines').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(text);
}

test('+ Scratch opens a note in place of the tab; typing autosaves; Preview, Split, and the tab back', async () => {
  const dir = tempDir('anubis-notes-');
  const userData = join(dir, 'userData');
  const { app, page } = await launch(userData);
  const refused = cspWatch(page);
  await expect(visibleTab(page)).toHaveCount(1);
  const wsId = (await activeWsId(page))!;

  // The left bar's Notes view: the last icon, Ctrl+Shift+5 / ⌘5.
  const icons = await page.locator('nav.activity [data-testid^="view-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(icons.at(-1)).toBe('view-notes');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Digit5' : 'Control+Shift+Digit5');
  await expect(page.getByTestId('notes-panel')).toBeVisible();

  await newScratch(page);
  await expect(page.getByTestId('note-view')).toHaveAttribute('data-note', 'scratch-1.md');
  await expect(noteRow(page, 'scratch-1.md')).toHaveAttribute('aria-selected', 'true');
  // The content area shows the note; the tab's shells are hidden, not gone.
  await expect(visibleTab(page)).toHaveCount(0);
  await expect(page.getByTestId('tab-view')).toHaveCount(1);
  const file = join(userData, 'notes', wsId, 'scratch-1.md');
  expect(readFileSync(file, 'utf8')).toBe('');

  // Typing is saved by itself.
  const md = [
    '# Plan',
    '',
    '| Who | What |',
    '| --- | --- |',
    '| Alice | tests |',
    '',
    '- [x] done',
    '- [ ] open',
    '',
    '<script>window.pwned = 1</script>',
    '',
    '![logo](https://example.com/logo.png)',
    '',
  ].join('\n');
  await typeInNote(page, md);
  await waitForFile(file, 5000, (s) => s.includes('| Alice | tests |') && s.includes('<script>'));
  // Monaco's worker (it finds the link) is a bundled file served from 'self': it starts, and the CSP refuses nothing.
  await expect.poll(() => page.workers().map((w) => w.url()).filter((u) => u.includes('editor.worker')).length).toBe(1);
  await expect(page.locator('.note-editor .detected-link')).toHaveCount(1);

  // App shortcuts win inside the editor: Ctrl+Shift+P opens the app's palette, not Monaco's.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+KeyP' : 'Control+Shift+KeyP');
  await expect(page.getByTestId('palette')).toBeVisible();
  await expect(page.locator('.quick-input-widget')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Preview: a heading, a table and a task list; the script is text, never run.
  await page.getByTestId('note-mode-preview').click();
  const preview = page.getByTestId('note-preview');
  await expect(preview.locator('h1')).toHaveText('Plan');
  await expect(preview.locator('table td').first()).toHaveText('Alice');
  await expect(preview.locator('input[type="checkbox"]')).toHaveCount(2);
  await expect(preview.locator('input[type="checkbox"]').first()).toBeChecked();
  await expect(preview).toContainText('<script>window.pwned = 1</script>');
  await expect(preview.locator('script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  await expect(preview.getByTestId('md-img')).toContainText('logo');
  await expect(page.getByTestId('note-editor')).toBeHidden();

  // Split: both. The switch is a radiogroup; the arrow keys move it.
  await page.getByTestId('note-mode-preview').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('note-mode-split')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('note-editor')).toBeVisible();
  await expect(page.getByTestId('note-preview')).toBeVisible();

  // The Sessions icon brings the shells back; Projects leaves them; Notes shows the note again; × closes it.
  await page.getByTestId('view-sessions').click();
  await expect(page.getByTestId('note-view')).toHaveCount(0);
  await expect(visibleTab(page)).toHaveCount(1);
  await page.getByTestId('view-projects').click();
  await expect(visibleTab(page)).toHaveCount(1);
  await page.getByTestId('view-notes').click();
  await expect(page.getByTestId('note-view')).toHaveAttribute('data-note', 'scratch-1.md');
  await expect(visibleTab(page)).toHaveCount(0);
  await page.getByTestId('view-projects').click();
  await expect(page.getByTestId('note-view')).toBeVisible();
  await page.getByTestId('note-close').click();
  await expect(page.getByTestId('note-view')).toHaveCount(0);
  await expect(visibleTab(page)).toHaveCount(1);
  await page.getByTestId('view-notes').click();
  await expect(page.getByTestId('note-empty')).toBeVisible();
  await expect(visibleTab(page)).toHaveCount(0);
  await page.getByTestId('view-sessions').click();
  await expect(visibleTab(page)).toHaveCount(1);
  await settle(page);
  await app.close();
  expect(refused).toEqual([]);
  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.workspaces[0].openNote).toBeNull();
});

test('a restart reopens the note, in the view it was left in', async () => {
  const dir = tempDir('anubis-notes-restart-');
  const userData = join(dir, 'userData');
  let { app, page } = await launch(userData);
  let refused = cspWatch(page);
  await newScratch(page);
  await typeInNote(page, '# Kept');
  await page.getByTestId('note-mode-split').click();
  const wsId = (await activeWsId(page))!;
  await waitForFile(join(userData, 'notes', wsId, 'scratch-1.md'), 5000, (s) => s.includes('# Kept'));
  await settle(page);
  await app.close();
  expect(refused).toEqual([]);

  ({ app, page } = await launch(userData));
  refused = cspWatch(page);
  await expect(page.getByTestId('note-view')).toHaveAttribute('data-note', 'scratch-1.md');
  await expect(page.getByTestId('note-mode-split')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('note-preview').locator('h1')).toHaveText('Kept');
  await expect(visibleTab(page)).toHaveCount(0);
  await app.close();
  expect(refused).toEqual([]);
});

test('rename, move and copy to another workspace, export a copy, delete to the trash', async () => {
  const dir = tempDir('anubis-notes-ops-');
  const userData = join(dir, 'userData');
  const trash = join(dir, 'trash');
  const exported = join(dir, 'exported.md');
  const { app, page } = await launch(userData, { ANUBIS_FAKE_TRASH: trash, ANUBIS_FAKE_SAVE_PATH: exported });
  const refused = cspWatch(page);
  const wsA = (await activeWsId(page))!;
  await newScratch(page);
  await typeInNote(page, 'alpha');
  await waitForFile(join(userData, 'notes', wsA, 'scratch-1.md'), 5000, (s) => s === 'alpha');

  // Rename with F2: `.md` is added, a bad name is refused with a reason, the open note follows.
  await noteRow(page, 'scratch-1.md').focus();
  await page.keyboard.press('F2');
  await page.getByTestId('note-rename').fill('bad/name');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('notes-flash')).toContainText('Use letters');
  await noteRow(page, 'scratch-1.md').dblclick();
  await page.getByTestId('note-rename').fill('Ideas');
  await page.keyboard.press('Enter');
  await expect(noteRow(page, 'Ideas.md')).toBeVisible();
  await expect(page.getByTestId('note-view')).toHaveAttribute('data-note', 'Ideas.md');
  expect(existsSync(join(userData, 'notes', wsA, 'Ideas.md'))).toBe(true);

  // Export…: a copy where the (stubbed) save dialog points; the note stays.
  await noteRow(page, 'Ideas.md').click({ button: 'right' });
  await page.getByTestId('note-menu-export').click();
  await expect(page.getByTestId('notes-flash')).toContainText(`Exported to ${exported}`);
  expect(readFileSync(exported, 'utf8')).toBe('alpha');
  expect(existsSync(join(userData, 'notes', wsA, 'Ideas.md'))).toBe(true);

  // A second workspace, with a note of the same name already in it.
  await page.getByTestId('ws-add').click();
  const wsB = (await activeWsId(page))!;
  expect(wsB).not.toBe(wsA);
  await newScratch(page);
  await page.getByTestId('note-view').waitFor();
  await noteRow(page, 'scratch-1.md').dblclick();
  await page.getByTestId('note-rename').fill('Ideas');
  await page.keyboard.press('Enter');
  await expect(noteRow(page, 'Ideas.md')).toBeVisible();
  await page.locator(`[data-testid="ws-tab"][data-ws-id="${wsA}"]`).click();
  await expect(page.getByTestId('note-view')).toHaveAttribute('data-note', 'Ideas.md');

  // Copy to the other workspace: it clashes there, so it becomes Ideas-2.md; the note stays here.
  await noteRow(page, 'Ideas.md').click({ button: 'right' });
  await page.getByTestId('note-menu-copy').click();
  await page.getByTestId('note-copy-target').click();
  await expect(page.getByTestId('notes-flash')).toContainText('Ideas-2.md');
  expect(readFileSync(join(userData, 'notes', wsB, 'Ideas-2.md'), 'utf8')).toBe('alpha');
  await expect(noteRow(page, 'Ideas.md')).toBeVisible();

  // Move: it leaves this workspace (Ideas-3.md there), and this workspace shows its tab again.
  await noteRow(page, 'Ideas.md').click({ button: 'right' });
  await page.getByTestId('note-menu-move').click();
  await page.getByTestId('note-move-target').click();
  await expect(noteRow(page, 'Ideas.md')).toHaveCount(0);
  await expect(page.getByTestId('note-view')).toHaveCount(0);
  expect(readdirSync(join(userData, 'notes', wsA))).toEqual([]);
  expect(readFileSync(join(userData, 'notes', wsB, 'Ideas-3.md'), 'utf8')).toBe('alpha');

  // Delete asks, then the note goes to the (stubbed) trash.
  await page.locator(`[data-testid="ws-tab"][data-ws-id="${wsB}"]`).click();
  await noteRow(page, 'Ideas-2.md').focus();
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('confirm')).toContainText('Delete “Ideas-2.md”?');
  await page.getByRole('button', { name: 'Delete note' }).click();
  await expect(noteRow(page, 'Ideas-2.md')).toHaveCount(0);
  expect(readdirSync(trash).some((f) => f.endsWith('Ideas-2.md'))).toBe(true);

  // Deleting a workspace says how many notes it has, and they go to the trash with it.
  await page.locator(`[data-testid="ws-tab"][data-ws-id="${wsB}"]`).click({ button: 'right' });
  await page.getByTestId('ws-delete').click();
  await expect(page.getByTestId('confirm')).toContainText('Its 2 notes go to the trash.');
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await expect.poll(() => existsSync(join(userData, 'notes', wsB))).toBe(false);
  expect(readdirSync(trash).some((f) => f.endsWith(wsB))).toBe(true);
  await settle(page);
  await app.close();
  expect(refused).toEqual([]);
});
