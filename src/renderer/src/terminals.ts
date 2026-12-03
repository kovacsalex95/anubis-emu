import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { useAnubis, whenSaved } from './store';
import { shiftEnterDecision } from '../../shared/keys';

/**
 * One xterm.js instance per window, kept outside React so a window survives dockview moving its
 * panel around. The terminal renders into its own <div>, which the panel re-parents on mount.
 */
type Entry = {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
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

function create(winId: string): Entry {
  const api = window.anubis;
  const el = document.createElement('div');
  el.className = 'term-el';
  el.dataset.winId = winId;
  const term = new Terminal({
    scrollback: 10_000,
    allowProposedApi: true,
    fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', monospace",
    fontSize: 13,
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
    if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey || e.altKey) return true;
    const key = e.key.toLowerCase();
    if (key === 'c') {
      const sel = term.getSelection();
      if (sel) void api.clipboard.write(sel);
      return false;
    }
    if (key === 'v') {
      void api.clipboard.read().then((text) => {
        if (text) term.paste(text);
      });
      return false;
    }
    if (key === 'f') {
      useAnubis.getState().setSearchOpen(winId, true);
      return false;
    }
    return true;
  });
  term.onData((d) => {
    if (entries.get(winId)?.ptyOpen) void api.pty.input(winId, d);
  });
  term.onResize(({ cols, rows }) => {
    if (entries.get(winId)?.ptyOpen) void api.pty.resize(winId, cols, rows);
  });
  term.textarea?.addEventListener('focus', () => useAnubis.getState().setActiveWin(winId));

  const entry: Entry = { term, fit, search, el, ptyOpen: false, opening: false, offEvent: null };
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
    await whenSaved();
    await window.anubis.pty.open(winId, entry.term.cols, entry.term.rows);
    entry.ptyOpen = true;
    useAnubis.getState().setExited(winId, false);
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
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      entry.term.loadAddon(webgl);
    } catch {
      // DOM renderer fallback.
    }
  }
  fitNow(winId);
  if (!entry.ptyOpen && !useAnubis.getState().exited[winId]) void openPty(winId, entry);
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
  entry.term.dispose();
  entry.el.remove();
  entries.delete(winId);
}

export function hasTerminal(winId: string): boolean {
  return entries.has(winId);
}
