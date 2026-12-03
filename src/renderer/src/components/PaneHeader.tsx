import { useState } from 'react';
import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { Columns2, Palette, RotateCcw, Rows2, X } from 'lucide-react';
import { TitleSchema } from '../../../shared/state';
import { COLOR_HEX } from '../colors';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { closeWindowAsked, newShellWindow } from '../actions';
import { canResume, resumeWindow } from '../resume';
import { IconButton, StatusDot } from './ui';

/** `/home/user/dev/x` → `~/dev/x`. */
export function shortPath(p: string, home: string): string {
  if (home.length > 1 && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
}

/**
 * The pane header, drawn as dockview's only tab (`singleTabMode="fullwidth"`), so the tab strip
 * *is* the header and dockview's drag-to-move still works. Status dot, name (double-click renames), cwd, and on
 * hover: split right, split down, resume (when resumable), colour, close. The focused pane gets the accent line.
 */
export function PaneHeader(props: IDockviewPanelHeaderProps) {
  const winId = props.api.id;
  const win = useAnubis((s) => s.windows.find((w) => w.id === winId));
  const home = useAnubis((s) => s.home);
  const info = useAnubis((s) => s.statuses[winId]);
  const focused = useAnubis((s) => s.activeWinId === winId);
  const resumable = useAnubis((s) => canResume(s.windows.find((w) => w.id === winId), s.statuses[winId], !!s.exited[winId]));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  if (!win) return null;

  const commit = () => {
    const t = draft.trim();
    if (TitleSchema.safeParse(t).success) useAnubis.getState().renameWindow(winId, t);
    setEditing(false);
  };
  const status = info?.status ?? (win.kind === 'shell' ? 'shell' : 'unknown');
  // Clicks on the buttons must not start dockview's tab drag or steal the terminal's focus first.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      className={focused ? 'pane-head focused' : 'pane-head'}
      data-testid="win-tab"
      data-win-id={winId}
      style={win.color ? ({ '--win-color': COLOR_HEX[win.color] } as React.CSSProperties) : undefined}
    >
      {win.color && <span className="pane-color" title={`colour: ${win.color}`} aria-hidden />}
      <StatusDot status={status} />
      {editing ? (
        <input
          className="inline-edit"
          autoFocus
          value={draft}
          maxLength={60}
          aria-label="Window name"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onPointerDown={stop}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setEditing(false);
            e.stopPropagation();
          }}
        />
      ) : (
        <span
          className="win-title"
          title="Double-click to rename"
          onDoubleClick={() => {
            setDraft(win.title);
            setEditing(true);
          }}
        >
          {win.title}
        </span>
      )}
      <span className="pane-cwd" title={win.cwd}>
        {shortPath(win.cwd, home)}
      </span>
      <span className="pane-acts" onPointerDown={stop} onMouseDown={stop}>
        <IconButton icon={Columns2} size="sm" label="Split right (Ctrl+Shift+E)" testId="split-right" onClick={() => newShellWindow(undefined, 'right', winId)} />
        <IconButton icon={Rows2} size="sm" label="Split down (Ctrl+Shift+O)" testId="split-down" onClick={() => newShellWindow(undefined, 'below', winId)} />
        {resumable && (
          <IconButton
            icon={RotateCcw}
            size="sm"
            label="Resume: types claude --resume … into this window"
            testId="pane-resume"
            onClick={() => void resumeWindow(winId)}
          />
        )}
        <IconButton
          icon={Palette}
          size="sm"
          label="Colour"
          testId="pane-color"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            useUi.getState().openColor({ kind: 'win', id: winId, x: Math.max(4, r.right - 230), y: r.bottom + 4 });
          }}
        />
        <IconButton icon={X} size="sm" label="Close window" testId="close-win" onClick={() => closeWindowAsked(winId)} />
      </span>
    </div>
  );
}
