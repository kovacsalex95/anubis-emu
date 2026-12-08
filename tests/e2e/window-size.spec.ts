import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';

/** decisions.md "The window's size is remembered, not its place". */
test('the window reopens at the size it was left at; its position is not stored', async () => {
  const userData = join(tempDir('anubis-window-size-'), 'userData');
  const first = await launch(userData);
  await expect(first.page.getByTestId('win-tab')).toHaveCount(1);
  // Nothing stored yet: today's default (or less, on a small screen).
  const before = await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize());
  expect(before[0]).toBeLessThanOrEqual(1400);
  expect(before[1]).toBeLessThanOrEqual(900);

  await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 700));
  await expect.poll(() => first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([1000, 700]);
  await first.app.close();

  const saved = JSON.parse(readFileSync(join(userData, 'state.json'), 'utf8'));
  expect(saved.windowSize).toEqual({ width: 1000, height: 700 });
  // Only the size: no position anywhere near it.
  expect(Object.keys(saved.windowSize).sort()).toEqual(['height', 'width']);
  expect(JSON.stringify(saved)).not.toMatch(/"(x|y|left|top|position|bounds)"\s*:/);

  const second = await launch(userData);
  await expect(second.page.getByTestId('win-tab')).toHaveCount(1);
  expect(await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([1000, 700]);
  // The page never sees it.
  expect(await second.page.evaluate(() => 'windowSize' in window.anubis.state.get())).toBe(false);
  await second.app.close();
});
