import { useEffect, useRef } from 'react';
import { SHORTCUT_ACTIONS } from '../../commands';
import { shortcutOf } from '../../platform';
import { fontStack } from '../../terminals';
import { setupMonaco, startWorkerService, THEME, monaco } from './monaco';

export type ScrollSync = {
  /** Called with the editor's scroll position as a fraction (0 at the top, 1 at the bottom). */
  onScroll?: (ratio: number) => void;
  /** Set by the editor: scrolls it to a fraction (the preview's position, in Split). */
  scrollTo?: { current: ((ratio: number) => void) | null };
};

type Props = {
  /** Changes when another note is shown: the editor then takes `value` as the new text. */
  docKey: string;
  value: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  fontFamily: string;
  fontSize: number;
  sync?: ScrollSync;
};

/**
 * The note's Markdown editor (Monaco). App shortcuts win: the page's capture-phase listener has already run them, and
 * this one (on the editor's container, still in the capture phase) stops them reaching Monaco, so Ctrl+Shift+P opens
 * the app's palette and Ctrl+Shift+B toggles the sidebar here as everywhere. Typing and plain Ctrl keys stay Monaco's.
 */
export default function NoteEditor({ docKey, value, onChange, onBlur, fontFamily, fontSize, sync }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const cb = useRef({ onChange, onBlur, sync });
  cb.current = { onChange, onBlur, sync };
  /** Set while the editor itself is being scrolled to the preview's position, so it does not echo back. */
  const following = useRef(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const m = setupMonaco();
    const ed = m.editor.create(el, {
      value,
      language: 'markdown',
      theme: THEME,
      automaticLayout: true,
      wordWrap: 'on',
      minimap: { enabled: false },
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      fontFamily: fontStack(fontFamily),
      fontSize,
      tabSize: 2,
      renderWhitespace: 'none',
      unicodeHighlight: { ambiguousCharacters: false },
      links: true,
      quickSuggestions: false,
      wordBasedSuggestions: 'off',
      padding: { top: 10, bottom: 10 },
      ariaLabel: 'Note',
    });
    editor.current = ed;
    startWorkerService();
    const subs = [
      ed.onDidChangeModelContent(() => cb.current.onChange(ed.getValue())),
      ed.onDidBlurEditorText(() => cb.current.onBlur()),
      ed.onDidScrollChange((e) => {
        if (!e.scrollTopChanged || following.current) return;
        const max = ed.getScrollHeight() - ed.getLayoutInfo().height;
        cb.current.sync?.onScroll?.(max > 0 ? e.scrollTop / max : 0);
      }),
    ];
    if (cb.current.sync?.scrollTo) {
      cb.current.sync.scrollTo.current = (ratio) => {
        const max = ed.getScrollHeight() - ed.getLayoutInfo().height;
        following.current = true;
        ed.setScrollTop(Math.max(0, ratio * max));
        following.current = false;
      };
    }
    const onKey = (e: KeyboardEvent) => {
      const id = shortcutOf(e);
      if (id && SHORTCUT_ACTIONS[id]) e.stopPropagation();
      else if (e.key === 'F1') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    el.addEventListener('keydown', onKey, true);
    ed.focus();
    return () => {
      el.removeEventListener('keydown', onKey, true);
      subs.forEach((s) => s.dispose());
      ed.getModel()?.dispose();
      ed.dispose();
      editor.current = null;
    };
    // Created once; a new note comes in through `docKey`, settings through their own effect.
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (ed && ed.getValue() !== value) {
      ed.setValue(value);
      ed.setScrollTop(0);
    }
    // Only when another note is shown: while typing, `value` is the editor's own text.
  }, [docKey]);

  useEffect(() => {
    editor.current?.updateOptions({ fontFamily: fontStack(fontFamily), fontSize });
  }, [fontFamily, fontSize]);

  return <div ref={host} className="note-editor" data-testid="note-editor" />;
}
