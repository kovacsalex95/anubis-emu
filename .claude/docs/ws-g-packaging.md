# G. Packaging and docs

**Goal:** installable builds for each platform and a README that says what works where.

**Depends on:** D.

## 1. electron-builder
- `linux`: targets `dir`, `rpm`, `deb`; `category: Development`; `desktop.entry` with `StartupWMClass: anubis-emu`;
  `executableName: anubis-emu`. rpm needs `rpmbuild` on the build machine.
- `mac`: target `dmg`, arch `x64` and `arm64`, `identity: null` (unsigned), `category: public.app-category.developer-tools`.
- `win`: target `nsis`, arch `x64`, `oneClick: false`, `artifactName` with `-experimental`.
- `asarUnpack: ['**/node_modules/node-pty/**']` (native module and, on Windows, conpty helpers).
- Icons: `build/icon.png` (1024×1024); electron-builder derives icns/ico.

## 2. afterPack
- Executable path per platform: Linux `<out>/<executableName>`, macOS `<out>/<productName>.app`, Windows
  `<out>/<productName>.exe`.
- `flipFuses(exe, { …same fuses…, resetAdHocDarwinSignature: platform === 'darwin' })`.
- Drop the Linux-only throw.

## 3. Scripts
`dist:linux`, `dist:mac`, `dist:win` = `electron-vite build && electron-builder --<os>`. Build each on its own OS (native
module).

## 4. README
- Support matrix: Linux (primary), macOS (supported, unsigned), Windows (experimental, WSL 2 required).
- Requirements per OS; where data lives per OS (`app.getPath('userData')`: `~/.config/anubis-emu`,
  `~/Library/Application Support/anubis-emu`, `%APPDATA%\anubis-emu`); secret store per OS.
- Install: rpm/deb, dmg (right-click → Open the first time), nsis (SmartScreen "More info → Run anyway").
- Keyboard shortcuts table per platform (generated from A's table by hand).
- Security model section (B).
- Link to `.claude/docs/manual-test-checklist.md`.
