/**
 * Monaco, bundled and offline under the page's strict CSP (decisions.md "Notes: Monaco under the CSP"). Only the
 * editor core, a few editing contributions and the Markdown language are imported: no CDN loader, no other languages,
 * no command palette. Workers are Vite `?worker` bundles, so they load from 'self' (the CSP forbids `blob:`), and the
 * codicon font is a bundled asset (`font-src 'self'`).
 */
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/editor/browser/coreCommands';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/editor/contrib/caretOperations/browser/transpose';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard';
import 'monaco-editor/editor/contrib/comment/browser/comment';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu';
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo';
import 'monaco-editor/editor/contrib/dnd/browser/dnd';
import 'monaco-editor/features/find/register';
import 'monaco-editor/editor/contrib/folding/browser/folding';
import 'monaco-editor/editor/contrib/indentation/browser/indentation';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations';
// Ctrl/⌘+click on a URL. Links are found in the editor worker; opening one goes through the page's window-open
// guard in main (http and https only, to the system browser).
import 'monaco-editor/editor/contrib/links/browser/links';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor';
import 'monaco-editor/editor/contrib/smartSelect/browser/smartSelect';
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations';
import 'monaco-editor/editor/common/standaloneStrings';
import 'monaco-css/base/browser/ui/codicons/codicon/codicon.css';
import 'monaco-css/base/browser/ui/codicons/codicon/codicon-modifiers.css';
import 'monaco-editor/languages/definitions/markdown/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices';
import { IEditorWorkerService } from 'monaco-editor/editor/common/services/editorWorker';

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** A CSS colour token of the app (tokens.css) as `#rrggbb`, for Monaco's theme, which takes hex only. */
function token(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
}

export const THEME = 'anubis-dark';

let ready = false;
/** The theme from the app's tokens, and the keys Monaco must not take (once). */
export function setupMonaco(): typeof monaco {
  if (ready) return monaco;
  ready = true;
  const bg = token('--bg-2', '#171a21');
  const fg = token('--fg', '#e7e9ee');
  const muted = token('--fg-3', '#6b7385');
  const accent = token('--accent', '#7c8cff');
  const pop = token('--bg-pop', '#1d2129');
  monaco.editor.defineTheme(THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: accent.slice(1) },
      { token: 'strong', fontStyle: 'bold' },
      { token: 'emphasis', fontStyle: 'italic' },
      { token: 'comment', foreground: muted.slice(1) },
    ],
    colors: {
      'editor.background': bg,
      'editor.foreground': fg,
      'editorLineNumber.foreground': muted,
      'editorLineNumber.activeForeground': fg,
      'editorCursor.foreground': accent,
      'editor.selectionBackground': `${accent}55`,
      'editor.lineHighlightBackground': '#ffffff08',
      'editor.lineHighlightBorder': '#00000000',
      'editorWidget.background': pop,
      'editorWidget.border': '#ffffff1f',
      'input.background': bg,
      'focusBorder': `${accent}99`,
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff24',
    },
  });
  // Monaco's own command palette and quick open are not bundled at all; these rules also drop the keys, so a
  // future contribution cannot take them back (the app's palette is Ctrl+Shift+P / ⇧⌘P).
  monaco.editor.addKeybindingRules([
    { keybinding: monaco.KeyCode.F1, command: null },
    { keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP, command: null },
  ]);
  return monaco;
}

/**
 * Monaco makes its worker service only when something asks for it, and with only these contributions nothing does,
 * so the link finder (which the service registers) would never run. Asked for once, after the first editor exists.
 */
export function startWorkerService(): void {
  StandaloneServices.get(IEditorWorkerService);
}

export { monaco };
