// Electron fuses, flipped in the packaged binary after electron-builder copies it.
// EnableEmbeddedAsarIntegrityValidation stays off: Electron does not check it on Linux, and on macOS and Windows it
// needs signing, which these builds do not have (.claude/docs/decisions.md "Electron fuses; asar integrity").
const path = require('node:path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

/** The file the fuses live in: the executable (Linux, Windows) or the .app bundle (macOS). */
function fuseTarget(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const product = packager.appInfo.productFilename;
  if (electronPlatformName === 'darwin' || electronPlatformName === 'mas') return path.join(appOutDir, `${product}.app`);
  if (electronPlatformName === 'win32') return path.join(appOutDir, `${product}.exe`);
  return path.join(appOutDir, packager.executableName);
}

exports.default = async function afterPack(context) {
  await flipFuses(fuseTarget(context), {
    version: FuseVersion.V1,
    // Flipping fuses breaks the ad-hoc signature of an unsigned macOS build: sign it ad hoc again.
    resetAdHocDarwinSignature: context.electronPlatformName === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
  });
};
