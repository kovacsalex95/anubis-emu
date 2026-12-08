// Packaging. Build each platform on its own OS (node-pty is a native module): pnpm dist:linux | dist:mac | dist:win.
// Fuses are flipped in build/afterPack.cjs. See .claude/docs/decisions.md "Electron fuses; asar integrity".
// A distribution (ANUBIS_DISTRIBUTION, see the README) is staged by the build into out/distribution/; its identity,
// icon, bundled providers and META template replace the app's own here. Without one this is the app's own build.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Configuration } from 'electron-builder';

type Staged = { name: string; title: string; appId: string; description: string; providers: string[]; metaStaged: boolean; icon: boolean };

const STAGE = join('out', 'distribution');
const resolvedFile = join(__dirname, STAGE, 'resolved.json');
const dist: Staged | null = existsSync(resolvedFile) ? (JSON.parse(readFileSync(resolvedFile, 'utf8')) as Staged) : null;

const name = dist?.name ?? 'anubis-emu';
const title = dist?.title ?? 'Anubis';
const description = dist?.description ?? 'Terminal workspace for Claude Code sessions';
/** Whether the build uses the app's own icon set: always, unless a distribution brings its own PNG. */
const ownIcon = !dist?.icon;
const cacheFilter = ['**/*', '!**/__pycache__/**', '!**/.pytest_cache/**', '!**/.venv/**'];

const config: Configuration = {
  appId: dist?.appId ?? 'io.github.kovacsalex95.anubis-emu',
  productName: name,
  directories: { output: 'release', buildResources: 'build' },
  files: ['out/**', '!out/distribution/**', 'package.json'],
  // A distribution's name becomes the package's: the app's userData folder and its secret-store key follow it.
  ...(dist ? { extraMetadata: { name, productName: name, desktopName: `${name}.desktop`, description } } : {}),
  asar: true,
  // node-pty's native module and its helpers (spawn-helper on macOS, conpty/winpty on Windows) must be real files.
  asarUnpack: ['**/node_modules/node-pty/**'],
  afterPack: 'build/afterPack.cjs',
  npmRebuild: false,
  // The app icon. A distribution's own PNG is the whole set, as before: electron-builder makes each platform's icon
  // from it. Every other build (a distribution without an icon included) takes the app's set from `pnpm icons`:
  // `mac.icon`, `win.icon` and `linux.icon` below.
  icon: ownIcon ? 'build/icon.png' : join(STAGE, 'icon.png'),
  // The Claude Code hook handler ships beside the asar; Settings → Integrations copies it into the app's data folder.
  extraResources: [
    { from: 'resources', to: 'resources' },
    // Read at run time (main/app/tray.ts): the Linux window icon, and the tray when there are no tray files.
    { from: ownIcon ? 'build/icons/256x256.png' : join(STAGE, 'icon.png'), to: 'icon.png' },
    // The app's own tray icons (`trayIconPath` picks the platform's). A distribution's PNG has none.
    ...(ownIcon ? [{ from: 'build/tray', to: 'tray' }] : []),
    // The META template, for Install META… and upgrades (caches left out); a distribution's overlay is staged into it.
    { from: dist?.metaStaged ? join(STAGE, 'meta') : 'providers/meta', to: 'providers/meta', filter: cacheFilter },
    // A distribution's bundled providers.
    ...(dist && dist.providers.length > 0 ? [{ from: join(STAGE, 'providers'), to: 'distribution/providers', filter: cacheFilter }] : []),
  ],

  linux: {
    target: ['dir', 'rpm', 'deb'],
    executableName: name,
    // NxN.png, installed by the deb and rpm into the hicolor theme as `<name>.png`.
    ...(ownIcon ? { icon: 'build/icons' } : {}),
    category: 'Development',
    syncDesktopName: true,
    synopsis: description,
    maintainer: 'Alex Kovacs',
    desktop: {
      entry: {
        Name: title,
        StartupWMClass: name,
        Comment: description,
        Keywords: 'claude;terminal;agents;',
      },
    },
  },

  mac: {
    target: [{ target: 'dmg', arch: ['x64', 'arm64'] }],
    category: 'public.app-category.developer-tools',
    ...(ownIcon ? { icon: 'build/icon.icns' } : {}),
    // Unsigned: Gatekeeper asks once (right-click → Open). Signing and notarization are not set up.
    identity: null,
    hardenedRuntime: false,
  },

  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    ...(ownIcon ? { icon: 'build/icon.ico' } : {}),
    artifactName: '${productName}-${version}-experimental-setup.${ext}',
  },

  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
  },
};

export default config;
