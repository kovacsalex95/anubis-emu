import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { useAnubis } from './store';
import { refreshWindowName } from './autoNames';
import { shiftEnterDecision } from '../../shared/keys';
import { shortcutOf } from './platform';
import { FONT_SIZE_DEFAULT, type TerminalSettings } from '../../shared/state';

/**
 * One xterm.js instance per window, kept outside React so a window survives dockview moving its
 * panel around. The terminal renders into its own <div>, which the panel re-parents on mount.
 */
type Entry = {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
  /** The WebGL renderer, loaded only while the window's tab is shown (Chromium keeps ~16 WebGL contexts). */
  webgl: WebglAddon | null;
  /** Context losses so far: after the second, the terminal stays on the DOM renderer. */
  webglLost: number;
  visible: boolean;
  ptyOpen: boolean;
  opening: boolean;
  offEvent: (() => void) | null;
};

const entries = new Map<string, Entry>();

/** The palette: background --bg-2, a muted cursor, the selection at accent 25%. */
export const THEME: ITheme = {
  background: '#171a21',
  foreground: '#cdd3de',
  cursor: '#a3aab8',
  cursorAccent: '#171a21',
  selectionBackground: 'rgba(124, 140, 255, 0.25)',
  selectionInactiveBackground: 'rgba(124, 140, 255, 0.14)',
  scrollbarSliderBackground: 'rgba(255, 255, 255, 0.08)',
  scrollbarSliderHoverBackground: 'rgba(255, 255, 255, 0.14)',
  scrollbarSliderActiveBackground: 'rgba(255, 255, 255, 0.2)',
  black: '#2a2f3a',
  red: '#f58f8f',
  green: '#7ee2a0',
  yellow: '#f5c26b',
  blue: '#8a9bff',
  magenta: '#c4a1ff',
  cyan: '#5fd4c8',
  white: '#cdd3de',
  brightBlack: '#6b7385',
  brightRed: '#ffa8a8',
  brightGreen: '#9cf0b8',
  brightYellow: '#ffd68f',
  brightBlue: '#a9b5ff',
  brightMagenta: '#d8bcff',
  brightCyan: '#86e6dc',
  brightWhite: '#f4f6fa',
};

const DEFAULT_TERMINAL: TerminalSettings = { fontSize: FONT_SIZE_DEFAULT, fontFamily: 'JetBrains Mono', scrollback: 10_000, copyOnSelect: false };

function terminalSettings(): TerminalSettings {
  return useAnubis.getState().settings?.terminal ?? DEFAULT_TERMINAL;
}

/** The user's family first, then the bundled font and the system monospace. */
export function fontStack(family: string): string {
  const fallbacks = "'JetBrains Mono', 'DejaVu Sans Mono', monospace";
  return family && family !== 'JetBrains Mono' ? `'${family}', ${fallbacks}` : fallbacks;
}

function create(winId: string): Entry {
  const api = window.anubis;
  const el = document.createElement('div');
  el.className = 'term-el';
  el.dataset.winId = winId;
  const ts = terminalSettings();
  const term = new Terminal({
    scrollback: ts.scrollback,
    allowProposedApi: true,
    fontFamily: fontStack(ts.fontFamily),
    fontSize: ts.fontSize,
    fontWeightBold: 700,
    cursorBlink: true,
    theme: THEME,
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  // Links open in the system browser; main re-checks the scheme (http/https only).
  term.loadAddon(new WebLinksAddon((_e, uri) => void api.openExternal(uri)));

  term.attachCustomKeyEventHandler((e) => {
    const nl = shiftEnterDecision(useAnubis.getState().statuses[winId]?.status, e);
    if (nl === 'drop') return false;
    if (nl !== 'pass') {
      e.preventDefault();
      if (entries.get(winId)?.ptyOpen) void api.pty.input(winId, nl.send);
      return false;
    }
    // An app shortcut never reaches the shell: xterm.js ignores preventDefault, so it must be refused here
    // (the page's own listener runs the action). Copy, paste and find act on this terminal.
    const id = shortcutOf(e);
    if (!id) return true;
    // Returning false only stops xterm. The browser's own action must be cancelled too: Ctrl+Shift+V is Chromium's
    // "paste as plain text", which fires a paste event that xterm handles as well (the text arrived twice).
    e.preventDefault();
    if (id === 'copy') {
      const sel = term.getSelection();
      if (sel) void api.clipboard.write(sel);
    } else if (id === 'paste') {
      void api.clipboard.read().then((text) => {
        if (text) term.paste(text);
      });
    } else if (id === 'find') {
      useAnubis.getState().setSearchOpen(winId, true);
    }
    return false;
  });
  term.onData((d) => {
    if (entries.get(winId)?.ptyOpen) void api.pty.input(winId, d);
  });
  term.onResize(({ cols, rows }) => {
    if (entries.get(winId)?.ptyOpen) void api.pty.resize(winId, cols, rows);
  });
  term.textarea?.addEventListener('focus', () => useAnubis.getState().setActiveWin(winId));
  // Copy on select (Settings → Terminal): once the selection settles.
  let selTimer: ReturnType<typeof setTimeout> | null = null;
  term.onSelectionChange(() => {
    if (!terminalSettings().copyOnSelect) return;
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const sel = term.getSelection();
      if (sel) void api.clipboard.write(sel);
    }, 150);
  });

  const entry: Entry = { term, fit, search, el, webgl: null, webglLost: 0, visible: false, ptyOpen: false, opening: false, offEvent: null };
  entries.set(winId, entry);
  return entry;
}

async function openPty(winId: string, entry: Entry): Promise<void> {
  if (entry.ptyOpen || entry.opening) return;
  entry.opening = true;
  entry.offEvent?.();
  entry.offEvent = window.anubis.pty.onEvent(winId, (ev) => {
    if (ev.t === 'd') entry.term.write(ev.d);
    else {
      entry.ptyOpen = false;
      entry.term.write(`\r\n\x1b[2m[shell exited: ${ev.code}]\x1b[0m\r\n`);
      useAnubis.getState().setExited(winId, true);
    }
  });
  try {
    await window.anubis.pty.open(winId, entry.term.cols, entry.term.rows);
    entry.ptyOpen = true;
    useAnubis.getState().setExited(winId, false);
    void refreshWindowName(winId);
  } catch (err) {
    entry.term.write(`\x1b[31m[could not open a shell: ${String(err).slice(0, 200)}]\x1b[0m\r\n`);
  } finally {
    entry.opening = false;
  }
}

/** Puts the window's terminal into `host`, opening the terminal and its shell the first time. */
export function attach(winId: string, host: HTMLElement): void {
  let entry = entries.get(winId);
  const fresh = !entry;
  if (!entry) entry = create(winId);
  if (entry.el.parentElement !== host) host.appendChild(entry.el);
  if (fresh) {
    entry.term.open(entry.el);
    const win = useAnubis.getState().windows.find((w) => w.id === winId);
    setVisible(winId, !!win && win.tabId === useAnubis.getState().activeTabId);
  }
  fitNow(winId);
  if (!entry.ptyOpen && !useAnubis.getState().exited[winId]) void openPty(winId, entry);
}

function loadWebgl(entry: Entry): void {
  if (entry.webgl || entry.webglLost >= 2) return;
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      entry.webglLost++;
      dropWebgl(entry);
    });
    entry.term.loadAddon(webgl);
    entry.webgl = webgl;
  } catch {
    // No WebGL: the DOM renderer draws.
    entry.webglLost = 2;
  }
}

function dropWebgl(entry: Entry): void {
  try {
    entry.webgl?.dispose();
  } catch {
    // already gone with its context
  }
  entry.webgl = null;
}

/**
 * A window's tab was shown or hidden. Shown terminals draw with WebGL; hidden ones give their context back, so any
 * number of windows across tabs stays under Chromium's limit. The buffer is kept either way.
 */
export function setVisible(winId: string, visible: boolean): void {
  const entry = entries.get(winId);
  if (!entry || !entry.el.isConnected) return;
  entry.visible = visible;
  if (visible) loadWebgl(entry);
  else dropWebgl(entry);
}

/** Applies Settings → Terminal to every open terminal. */
export function applyTerminalSettings(ts: TerminalSettings): void {
  for (const [winId, e] of entries) {
    const o = e.term.options;
    if (o.fontSize !== ts.fontSize) o.fontSize = ts.fontSize;
    const fam = fontStack(ts.fontFamily);
    if (o.fontFamily !== fam) o.fontFamily = fam;
    if (o.scrollback !== ts.scrollback) o.scrollback = ts.scrollback;
    fitNow(winId);
  }
}

export function fitNow(winId: string): void {
  const entry = entries.get(winId);
  if (!entry || !entry.el.isConnected || entry.el.clientWidth === 0) return;
  try {
    entry.fit.fit();
  } catch {
    // not laid out yet
  }
}

export function focus(winId: string): void {
  entries.get(winId)?.term.focus();
}

export function restartShell(winId: string): void {
  const entry = entries.get(winId);
  if (!entry) return;
  useAnubis.getState().setExited(winId, false);
  entry.term.reset();
  void openPty(winId, entry);
}

export function searchNext(winId: string, text: string, backwards = false): boolean {
  const entry = entries.get(winId);
  if (!entry || !text) return false;
  const opts = { caseSensitive: false, decorations: { matchOverviewRuler: '#f5b544', activeMatchColorOverviewRuler: '#7c8cff' } };
  return backwards ? entry.search.findPrevious(text, opts) : entry.search.findNext(text, { ...opts, incremental: false });
}

export function clearSearch(winId: string): void {
  entries.get(winId)?.search.clearDecorations();
}

/** Closes the shell (SIGHUP) and frees the terminal. */
export function destroy(winId: string): void {
  const entry = entries.get(winId);
  void window.anubis.pty.close(winId);
  if (!entry) return;
  entry.offEvent?.();
  dropWebgl(entry);
  entry.term.dispose();
  entry.el.remove();
  entries.delete(winId);
}

/** For the terminal's right-click menu. */
export function selectionOf(winId: string): string {
  return entries.get(winId)?.term.getSelection() ?? '';
}

export function copySelection(winId: string): void {
  const sel = selectionOf(winId);
  if (sel) void window.anubis.clipboard.write(sel);
}

export function pasteInto(winId: string): void {
  const term = entries.get(winId)?.term;
  if (!term) return;
  void window.anubis.clipboard.read().then((text) => {
    if (text) term.paste(text);
  });
  term.focus();
}

export function selectAll(winId: string): void {
  entries.get(winId)?.term.selectAll();
}

/** Clears the scrollback and the screen (the shell's own output stays as it is). */
export function clearTerminal(winId: string): void {
  entries.get(winId)?.term.clear();
}

export function hasTerminal(winId: string): boolean {
  return entries.has(winId);
}
