import { defineConfig } from '@playwright/test';

/** Checks against a real, interactive `claude` (they spend usage): run only on purpose, `pnpm test:real`. */
export default defineConfig({
  testDir: '.',
  timeout: 300_000,
  workers: 1,
  reporter: 'list',
});
