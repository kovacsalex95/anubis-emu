import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, tempDir, typeLine, waitForFile } from './helpers';

test('one terminal runs a login shell, resizes, and draws full-screen programs', async () => {
  const dir = tempDir('anubis-shell-');
  const { app, page } = await launch(join(dir, 'userData'));
  await page.locator('.xterm').first().waitFor();
  await page.waitForTimeout(1500);
  await page.locator('.xterm').first().click();

  const out = join(dir, 'out.txt');
  await typeLine(page, `echo "ok $((6*7)) $TERM $COLORTERM \${ELECTRON_RUN_AS_NODE:-clean}" > ${out}`);
  expect((await waitForFile(out)).trim()).toBe('ok 42 xterm-256color truecolor clean');

  const size1 = join(dir, 'size1.txt');
  await typeLine(page, `stty size > ${size1}`);
  const before = (await waitForFile(size1, 10_000, (s) => s.trim().length > 0)).trim();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 600));
  await page.waitForTimeout(800);
  const size2 = join(dir, 'size2.txt');
  await typeLine(page, `stty size > ${size2}`);
  const after = (await waitForFile(size2, 10_000, (s) => s.trim().length > 0)).trim();
  expect(after).not.toBe(before);

  await typeLine(page, 'vi -c "set nu" /etc/os-release');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(dir, 'vim.png') });
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await typeLine(page, 'htop');
  await page.waitForTimeout(1800);
  await page.screenshot({ path: join(dir, 'htop.png') });
  await page.keyboard.press('q');
  console.log(`screenshots in ${dir}`);
  await app.close();
});
