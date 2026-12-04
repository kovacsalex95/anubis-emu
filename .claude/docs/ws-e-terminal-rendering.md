# E. Terminal rendering

**Goal:** many windows keep rendering well; basic terminal preferences exist.

**Depends on:** nothing (zoom keys come from A's shortcut table).

## 1. WebGL only where visible
Every window of every tab stays mounted (`renderer: 'always'` and all `TabView`s rendered) and each loads a WebGL
addon. Chromium keeps about 16 WebGL contexts; past that, old ones are lost and those terminals silently drop to the DOM
renderer.

- `terminals.ts`: `Entry.webgl: WebglAddon | null`; `setVisible(winId, visible)`: visible → load WebGL (if not loaded and
  not disabled for this entry), hidden → dispose it. On context loss: dispose, mark `webglLost`; retry once on the next
  hide/show cycle, then stay on the DOM renderer.
- `TabView` calls `setVisible` for its windows when `visible` changes (and on mount).
- Keep `renderer: 'always'` (the xterm buffer and DOM survive tab switches).

Acceptance: 25 windows across 4 tabs; switching tabs renders each visible terminal with WebGL; no "context lost"
warnings in the console while switching.

## 2. Terminal preferences
`settings.terminal = { fontSize (10–24, default 13), fontFamily (default 'JetBrains Mono'), scrollback (1000–100000,
default 10000), copyOnSelect (default false) }` (zod with `.catch` defaults like `ui`).
- Zoom shortcuts (A): change `fontSize` ±1 / reset; applied to every terminal (`term.options.fontSize`, then fit).
- `copyOnSelect`: `term.onSelectionChange` → clipboard write (debounced 100 ms) when a selection exists.
- Settings UI lives in F (Settings → Terminal).

## Tests
- Unit: terminal settings schema defaults and clamping.
- e2e: zoom key changes the computed font size of `.xterm-rows`.
