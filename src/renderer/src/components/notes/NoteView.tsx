import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Code, Columns2, Eye, FileOutput, X, type LucideIcon } from 'lucide-react';
import { NOTE_MODES, type NoteMode } from '../../../../shared/notes';
import { exportNote, flash, noteMode, setEditorFlush, setNoteMode } from '../../notes';
import { useAnubis } from '../../store';
import { IconButton } from '../ui';
import { NotePreview } from './NotePreview';
import type { ScrollSync } from './NoteEditor';

/** Monaco is loaded only when a note is first shown: the app starts without it. */
const NoteEditor = lazy(() => import('./NoteEditor'));

const SAVE_DELAY_MS = 500;
const MODE_LABEL: Record<NoteMode, { label: string; icon: LucideIcon }> = {
  editor: { label: 'Editor', icon: Code },
  split: { label: 'Split', icon: Columns2 },
  preview: { label: 'Preview', icon: Eye },
};

type Loaded = { key: string; text: string } | { key: string; error: string } | null;

/**
 * The open note, in place of the workspace's tab (decisions.md "Notes"): its name, the Editor / Split / Preview switch,
 * Export… and ×, which shows the tab again. Typing is saved 500 ms after the last change, when the editor loses
 * focus, and when another note or the tab is shown; main writes atomically and refuses over 5 MB.
 */
export function NoteView({ workspaceId, name }: { workspaceId: string; name: string }) {
  const key = `${workspaceId}/${name}`;
  const [loaded, setLoaded] = useState<Loaded>(null);
  const [mode, setMode] = useState<NoteMode>(() => noteMode(workspaceId, name));
  const terminal = useAnubis((s) => s.settings?.terminal);
  const text = useRef('');
  /** What is typed but not saved yet, with the note it belongs to (it may no longer be the shown one). */
  const pending = useRef<{ ws: string; name: string; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [preview, setPreview] = useState('');
  // The preview follows typing without holding it up (a long note renders in the background).
  const shown = useDeferredValue(preview);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    try {
      const r = await window.anubis.notes.write(p.ws, p.name, p.text);
      if (!r.ok) flash(`Not saved: ${r.error}`, true);
    } catch (err) {
      console.error('note save refused', err);
      flash('Not saved: the note could not be written.', true);
    }
  }, []);

  // Load the note; save the previous one first.
  useEffect(() => {
    let live = true;
    setMode(noteMode(workspaceId, name));
    void (async () => {
      await save();
      const r = await window.anubis.notes.read(workspaceId, name).catch(() => ({ ok: false as const, error: 'The note could not be read.' }));
      if (!live) return;
      if (r.ok) {
        text.current = r.text;
        setPreview(r.text);
        setLoaded({ key, text: r.text });
      } else setLoaded({ key, error: r.error });
    })();
    return () => {
      live = false;
      void save();
    };
  }, [workspaceId, name, key, save]);

  // Rename, move, delete and export save first; so does closing the window.
  useEffect(() => {
    setEditorFlush(save);
    const onHide = () => void save();
    window.addEventListener('beforeunload', onHide);
    return () => {
      setEditorFlush(null);
      window.removeEventListener('beforeunload', onHide);
    };
  }, [save]);

  const onChange = useCallback(
    (t: string) => {
      text.current = t;
      pending.current = { ws: workspaceId, name, text: t };
      setPreview(t);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
    },
    [workspaceId, name, save],
  );

  const pick = (m: NoteMode) => {
    setMode(m);
    setNoteMode(workspaceId, name, m);
  };
  const onSegKey = (e: KeyboardEvent) => {
    const i = NOTE_MODES.indexOf(mode);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = NOTE_MODES[(i + step + NOTE_MODES.length) % NOTE_MODES.length]!;
    pick(next);
    (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
  };

  // Split: each side follows the other's scroll position, proportionally.
  const editorTo = useRef<((r: number) => void) | null>(null);
  const previewTo = useRef<((r: number) => void) | null>(null);
  const editorSync = useMemo<ScrollSync>(() => ({ scrollTo: editorTo, onScroll: (r) => previewTo.current?.(r) }), []);
  const previewSync = useMemo<ScrollSync>(() => ({ scrollTo: previewTo, onScroll: (r) => editorTo.current?.(r) }), []);

  const ready = loaded && loaded.key === key && 'text' in loaded ? loaded : null;
  return (
    <section className="note-view" data-testid="note-view" data-note={name} aria-label={`Note ${name}`}>
      <header className="note-head">
        <span className="note-name" title={name}>
          {name}
        </span>
        <div className="seg" role="radiogroup" aria-label="View" onKeyDown={onSegKey} data-testid="note-mode">
          {NOTE_MODES.map((m) => {
            const Icon = MODE_LABEL[m].icon;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                tabIndex={mode === m ? 0 : -1}
                className={mode === m ? 'seg-btn on' : 'seg-btn'}
                data-mode={m}
                data-testid={`note-mode-${m}`}
                onClick={() => pick(m)}
              >
                <Icon size={13} aria-hidden /> {MODE_LABEL[m].label}
              </button>
            );
          })}
        </div>
        <span className="note-head-acts">
          <IconButton icon={FileOutput} label="Export…" testId="note-export" onClick={() => void exportNote(workspaceId, name)} />
          <IconButton icon={X} label="Show the tab again" testId="note-close" onClick={() => void save().then(() => (useAnubis.getState().closeNote(workspaceId), useAnubis.getState().showContent('tab')))} />
        </span>
      </header>
      {loaded && loaded.key === key && 'error' in loaded && (
        <p className="v-note error" data-testid="note-error">
          {loaded.error}
        </p>
      )}
      {ready && (
        <div className={`note-body mode-${mode}`}>
          <div className="note-pane note-pane-editor" hidden={mode === 'preview'}>
            <Suspense fallback={<p className="v-note">Loading the editor…</p>}>
              <NoteEditor
                docKey={key}
                value={ready.text}
                onChange={onChange}
                onBlur={() => void save()}
                fontFamily={terminal?.fontFamily ?? 'JetBrains Mono'}
                fontSize={terminal?.fontSize ?? 13}
                sync={editorSync}
              />
            </Suspense>
          </div>
          {mode !== 'editor' && <NotePreview text={shown} sync={previewSync} />}
        </div>
      )}
    </section>
  );
}
