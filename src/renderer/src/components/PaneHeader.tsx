import { useState } from 'react';
import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { Columns2, FolderInput, MessageSquarePlus, Palette, Pencil, RotateCcw, Rows2, Sparkles, SquarePlus, X } from 'lucide-react';
import type { MenuItem } from './ui';
import { moveToNewTab, moveToTab } from '../views/sessions/treeActions';
import { TitleSchema } from '../../../shared/state';
import { COLOR_HEX } from '../colors';
import { useAnubis } from '../store';
import { anchorUnder, useUi } from '../ui';
import { cancelPane, closeWindowAsked, newShellPane } from '../actions';
import { canResume, resumeWindow } from '../resume';
import { refreshNow, useRenaming } from '../autoNames';
import { useShownFolder } from '../liveFolders';
import { autoSessionName, shellFolder } from '../launch';
import { IconButton, StatusDot } from './ui';
import { keyLabel, labelWithKey } from '../platform';
import { shortenHome } from '../../../shared/paths';

/**
 * The "Automatic name" checkbox: on, the name is recomputed at once and kept up to date; off, the current name stays.
 */
export function toggleAutoName(kind: 'tab' | 'win', id: string, on: boolean): void {
  useAnubis.getState().setTitleAuto(kind, id, on);
  if (on) refreshNow(kind, id);
}

/** `/home/user/dev/x` → `~/dev/x`. */
export const shortPath = shortenHome;

/**
 * The pane header, drawn as dockview's only tab (`singleTabMode="fullwidth"`), so the tab strip
 * *is* the header and dockview's drag-to-move still works. Status dot, name (double-click edits name and colour), cwd, and on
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
  useRenaming('win', winId, editing);
  // The folder the shell is in now (it follows `cd`), not only where new shells open.
  const shown = useShownFolder(winId, win?.cwd ?? '');
  const pending = useUi((s) => !!s.pendingPanes[winId]);
  const shellGone = useAnubis((s) => !!s.exited[winId]);
  if (!win) return pending ? <PendingHeader paneId={winId} /> : null;

  const commit = () => {
    const t = draft.trim();
    if (TitleSchema.safeParse(t).success) useAnubis.getState().renameWindow(winId, t);
    setEditing(false);
  };
  const status = info?.status ?? (win.kind === 'shell' ? 'shell' : 'unknown');
  // No Claude Code running in this shell (never started, or it has ended and the shell is still there).
  const claudeButtons = !shellGone && (status === 'shell' || status === 'exited');
  const startRename = () => {
    setDraft(win.title);
    setEditing(true);
  };
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const st = useAnubis.getState();
    const others = st.tabs.filter((t) => t.id !== win.tabId);
    const items: MenuItem[] = [
      { label: 'Rename', icon: Pencil, onSelect: startRename },
      { label: 'Automatic name', checked: !!win.titleAuto, testId: 'ctx-auto-name', onSelect: () => toggleAutoName('win', winId, !win.titleAuto) },
      { label: 'Colour…', icon: Palette, onSelect: () => useUi.getState().openColor({ kind: 'win', id: winId, x: e.clientX, y: e.clientY }) },
      { label: 'Split right', icon: Columns2, hint: keyLabel('splitRight'), onSelect: () => void newShellPane(undefined, 'right', winId) },
      { label: 'Split down', icon: Rows2, hint: keyLabel('splitDown'), onSelect: () => void newShellPane(undefined, 'below', winId) },
      ...(resumable ? [{ label: 'Resume', icon: RotateCcw, onSelect: () => void resumeWindow(winId) } as MenuItem] : []),
      'separator',
      ...others.map((t): MenuItem => ({ label: `Move to “${t.title}”`, icon: FolderInput, onSelect: () => moveToTab(winId, t.id) })),
      { label: 'Move to a new tab', icon: SquarePlus, onSelect: () => moveToNewTab(winId) },
      'separator',
      { label: 'Close window', icon: X, danger: true, testId: 'ctx-close', onSelect: () => closeWindowAsked(winId) },
    ];
    useUi.getState().openContextMenu({ label: win.title, x: e.clientX, y: e.clientY, items });
  };
  // Clicks on the buttons must not start dockview's tab drag or steal the terminal's focus first.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      className={focused ? 'pane-head focused' : 'pane-head'}
      data-testid="win-tab"
      data-win-id={winId}
      onContextMenu={onContextMenu}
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
          title="Double-click to edit its name and colour"
          onDoubleClick={(e) => useUi.getState().openEdit({ kind: 'win', id: winId, ...anchorUnder(e.currentTarget, 0) })}
        >
          {win.title}
        </span>
      )}
      <span className="pane-cwd" title={shown} data-testid="pane-cwd">
        {shortPath(shown, home)}
      </span>
      {claudeButtons && <ClaudeButtons winId={winId} busy={!!info?.foreground} />}
      <span className="pane-acts" onPointerDown={stop} onMouseDown={stop}>
        <IconButton icon={Columns2} size="sm" label={labelWithKey('Split right', 'splitRight')} testId="split-right" onClick={() => newShellPane(undefined, 'right', winId)} />
        <IconButton icon={Rows2} size="sm" label={labelWithKey('Split down', 'splitDown')} testId="split-down" onClick={() => newShellPane(undefined, 'below', winId)} />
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

/** A new shell's pane while it picks its folder: a "New shell" title and ×, which closes it with nothing started. */
function PendingHeader({ paneId }: { paneId: string }) {
  return (
    <div className="pane-head pending" data-testid="pending-tab" data-pane-id={paneId}>
      <span className="win-title">New shell</span>
      <span className="pane-acts" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        <IconButton icon={X} size="sm" label="Close: no shell is started" testId="pending-close" onClick={() => cancelPane(paneId)} />
      </span>
    </div>
  );
}

/**
 * Claude Code (this shell, an optional starter prompt) and Claude Session (New session with "This shell" chosen and
 * its folder filled in), at the top of a shell with no Claude Code running; always visible, not only on hover. A
 * program in the foreground disables them: a launch only types into a shell at its prompt. A narrow pane shows the
 * icons only.
 */
function ClaudeButtons({ winId, busy }: { winId: string; busy: boolean }) {
  const why = busy ? 'The shell is busy' : undefined;
  const session = async () => {
    const folder = (await shellFolder(winId)) ?? '';
    const name = folder ? await autoSessionName(winId, folder) : '';
    useUi.getState().openNewSession({ cwd: folder || null, name, key: '', winId });
  };
  return (
    <span className="pane-claude" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="btn pane-claude-btn"
        disabled={busy}
        title={why ?? 'Claude Code: start it in this shell, with an optional starter prompt'}
        aria-label="Claude Code"
        onClick={() => useUi.getState().openClaudeCode(winId)}
        data-testid="pane-claude-code"
      >
        <Sparkles size={13} aria-hidden />
        <span className="lbl">Claude Code</span>
      </button>
      <button
        type="button"
        className="btn pane-claude-btn"
        disabled={busy}
        title={why ?? 'Claude Session: New session, started in this shell'}
        aria-label="Claude Session"
        onClick={() => void session()}
        data-testid="pane-claude-session"
      >
        <MessageSquarePlus size={13} aria-hidden />
        <span className="lbl">Claude Session</span>
      </button>
    </span>
  );
}
