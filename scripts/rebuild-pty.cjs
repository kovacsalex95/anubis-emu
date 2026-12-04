// node-pty for Electron. macOS and Windows: node-pty ships N-API prebuilds (prebuilds/<platform>-<arch>) that load in
// Electron as they are, so nothing is compiled (no Xcode or Visual Studio needed). Linux has no prebuild: rebuild it
// for the installed Electron. `--force` rebuilds on any platform.
const { spawnSync } = require('node:child_process');

const force = process.argv.includes('--force');
if (process.platform !== 'linux' && !force) {
  console.log(`node-pty: using its ${process.platform} prebuild (no rebuild needed).`);
  process.exit(0);
}
const bin = process.platform === 'win32' ? 'electron-rebuild.cmd' : 'electron-rebuild';
const res = spawnSync(bin, ['-f', '-o', 'node-pty'], { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(res.status ?? 1);
