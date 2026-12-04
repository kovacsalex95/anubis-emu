import { useEffect, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useAnubis } from '../store';
import { attach, clearSearch, clearTerminal, copySelection, fitNow, focus, pasteInto, restartShell, searchNext, selectAll, selectionOf } from '../terminals';
import { useUi } from '../ui';
import { keyLabel } from '../platform';
import { closeWindowNow } from '../actions';
import { canResume, resumeWindow } from '../resume';
import { ArrowDown, ArrowUp, ClipboardPaste, Copy, Eraser, Search, TextSelect, X } from 'lucide-react';
import { IconButton } from './ui';

export function TerminalPanel(props: IDockviewPanelProps) {
  const winId = props.api.id;
  const hostRef = useRef<HTMLDivElement>(null);
  const exited = useAnubis((s) => !!s.exited[winId]);
  const searchOpen = useAnubis((s) => !!s.searchOpen[winId]);
  const resumable = useAnubis((s) => canResume(s.windows.find((w) => w.id === winId), s.statuses[winId], !!s.exited[winId]));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    attach(winId, host);
    const ro = new ResizeObserver(() => fitNow(winId));
    ro.observe(host);
    const sub = props.api.onDidActiveChange((e) => {
      if (e.isActive) {
        focus(winId);
        useAnubis.getState().setActiveWin(winId);
      }
    });
    return () => {
      ro.disconnect();
      sub.dispose();
    };
  }, [winId, props.api]);

  return (
    <div className="term-panel" data-testid="term-panel" data-win-id={winId}>
      <div
        className="term-host"
        ref={hostRef}
        onContextMenu={(e) => {
          e.preventDefault();
          const hasSel = selectionOf(winId) !== '';
          useUi.getState().openContextMenu({
            label: 'Terminal',
            x: e.clientX,
            y: e.clientY,
            items: [
              { label: 'Copy', icon: Copy, hint: keyLabel('copy'), disabled: !hasSel, testId: 'ctx-copy', onSelect: () => copySelection(winId) },
              { label: 'Paste', icon: ClipboardPaste, hint: keyLabel('paste'), testId: 'ctx-paste', onSelect: () => pasteInto(winId) },
              { label: 'Select all', icon: TextSelect, onSelect: () => selectAll(winId) },
              'separator',
              { label: 'Find…', icon: Search, hint: keyLabel('find'), onSelect: () => useAnubis.getState().setSearchOpen(winId, true) },
              { label: 'Clear scrollback', icon: Eraser, testId: 'ctx-clear', onSelect: () => clearTerminal(winId) },
            ],
          });
        }}
      />
      {searchOpen && <SearchBar winId={winId} />}
      {resumable && <ResumeBar winId={winId} />}
      {exited && (
        <div className="exited-bar">
          <span>The shell has exited.</span>
          <button type="button" className="btn primary" onClick={() => restartShell(winId)}>
            Restart shell
          </button>
          <button type="button" className="btn" onClick={() => closeWindowNow(winId)}>
            Close window
          </button>
        </div>
      )}
    </div>
  );
}

/** Nothing resumes on its own; this bar types `claude --resume …` when clicked. */
function ResumeBar({ winId }: { winId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  return (
    <div className="exited-bar resume-bar" data-testid="resume-bar">
      <span>{error ?? 'This Claude session is not running.'}</span>
      <button
        type="button"
        className="btn primary"
        data-testid="resume"
        disabled={typing}
        title="types claude --resume … into this window"
        onClick={async () => {
          setTyping(true);
          const res = await resumeWindow(winId);
          setTyping(false);
          setError(res.ok ? null : res.error);
        }}
      >
        Resume
      </button>
    </div>
  );
}

function SearchBar({ winId }: { winId: string }) {
  const [text, setText] = useState('');
  const [miss, setMiss] = useState(false);
  const close = () => {
    clearSearch(winId);
    useAnubis.getState().setSearchOpen(winId, false);
    focus(winId);
  };
  return (
    <div className="search-bar" data-testid="search-bar">
      <input
        autoFocus
        placeholder="Search"
        value={text}
        className={miss ? 'miss' : ''}
        onChange={(e) => {
          setText(e.target.value);
          setMiss(e.target.value !== '' && !searchNext(winId, e.target.value));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
          if (e.key === 'Enter') setMiss(!searchNext(winId, text, e.shiftKey));
        }}
      />
      <IconButton icon={ArrowUp} size="sm" label="Previous (Shift+Enter)" onClick={() => setMiss(!searchNext(winId, text, true))} />
      <IconButton icon={ArrowDown} size="sm" label="Next (Enter)" onClick={() => setMiss(!searchNext(winId, text))} />
      <IconButton icon={X} size="sm" label="Close search (Esc)" onClick={close} />
    </div>
  );
}
