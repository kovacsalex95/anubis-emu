import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { prepareDistribution } from './scripts/distribution';

/**
 * A distribution given at build time (`ANUBIS_DISTRIBUTION=/abs/path`) is validated and staged into out/distribution/
 * now, and its resolved values are compiled into main and the page. Unset: the app's own build.
 */
const distribution = prepareDistribution(process.env, __dirname);
const define = distribution ? { __ANUBIS_DISTRIBUTION__: JSON.stringify(distribution) } : {};

/**
 * Dev server only (`pnpm dev`): Vite's HMR needs an inline preamble script and a websocket, which the
 * production CSP forbids. The built app (`loadFile`) always ships the strict CSP from index.html.
 */
function devCsp(): Plugin {
  return {
    name: 'anubis-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        .replace("connect-src 'none'", "connect-src 'self' ws://localhost:*");
    },
  };
}

export default defineConfig({
  main: {
    define,
    build: {
      externalizeDeps: true,
      rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } },
    },
  },
  preload: {
    // A sandboxed preload must be one self-contained CommonJS file: bundle everything but 'electron'.
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].js' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    define,
    plugins: [react(), devCsp()],
    // monaco-editor's package exports map every subpath to a `.js` file, so its CSS (the codicon font's) is reached
    // by this alias instead (decisions.md "Notes: Monaco under the CSP").
    resolve: { alias: [{ find: /^monaco-css\/(.*)$/, replacement: `${resolve(__dirname, 'node_modules/monaco-editor/esm/vs')}/$1` }] },
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } } },
  },
});
