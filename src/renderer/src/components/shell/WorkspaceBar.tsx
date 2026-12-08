import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { Palette, Pencil, Plus, Trash2, ListPlus } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { ShortcutId } from '../../../../shared/shortcuts';
import { TitleSchema, type Workspace } from '../../../../shared/state';
import { sortedWorkspaces } from '../../../../shared/workspaces';
import { COLOR_HEX } from '../../colors';
import { deleteWorkspaceAsked } from '../../actions';
import { keyLabel } from '../../platform';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { Badge, IconButton, StatusDot, type MenuItem } from '../ui';
import { hasCustomButtons, isDragRegion } from '../../../../shared/windowChrome';
import { startWindowChrome, useWindowChrome } from '../../windowChrome';
import { AppMenu, WindowButtons } from './TitleBarParts';

/** Busy and needs-you counts of one workspace's windows (from the status engine). */
function useCounts(workspaceId: string): { busy: number; needs: number } {
  return useAnubis(
    useShallow((s) => {
      const tabs = new Set(s.tabs.filter((t) => t.workspaceId === workspaceId).map((t) => t.id));
      let busy = 0;
      let needs = 0;
      for (const w of s.windows) {
        if (!tabs.has(w.tabId)) continue;
        const st = s.statuses[w.id]?.status;
        if (st === 'busy') busy++;
        else if (st === 'needs-you') needs++;
      }
      return { busy, needs };
    }),
  );
}

export function workspaceMenu(ws: Workspace, onRename: () => void, anchor: () => DOMRect | undefined): MenuItem[] {
  const st = useAnubis.getState();
  return [
    { label: 'Rename', icon: Pencil, testId: 'ws-rename', onSelect: onRename },
    {
      label: 'Colour',
      icon: Palette,
      testId: 'ws-color',
      onSelect: () => {
        const r = anchor();
        useUi.getState().openColor({ kind: 'workspace', id: ws.id, x: (r?.left ?? 60) + 8, y: (r?.bottom ?? 40) + 4 });
      },
    },
    { label: 'Automatic name', checked: ws.titleAuto, testId: 'ws-auto', onSelect: () => st.setWorkspaceAuto(ws.id, !ws.titleAuto) },
    { label: 'Projects, folders, Jira…', icon: ListPlus, testId: 'ws-items', onSelect: () => useUi.getState().openItems({ workspaceId: ws.id, section: 'projects' }) },
    'separator',
    { label: 'Delete workspace…', icon: Trash2, danger: true, disabled: st.workspaces.length <= 1, testId: 'ws-delete', onSelect: () => deleteWorkspaceAsked(ws.id) },
  ];
}

/**
 * The window's title bar (decisions.md "The window's own title bar"): the hamburger, the workspaces as tabs, `+`,
 * then the window buttons where nothing native draws them. A click on a tab shows that workspace (with the tab
 * selected there); right-click renames, colours, sets the automatic name, deletes; drag reorders. Every workspace's
 * shells keep running. The bar's empty part moves the window, and a double-click there maximizes (natively, on every
 * platform); its tabs and buttons are no drag region, so they click and drag-reorder as before.
 */
export function WorkspaceBar() {
  const mode = useWindowChrome((s) => s.mode);
  useEffect(() => startWindowChrome(), []);
  const workspaces = useAnubis((s) => s.workspaces);
  const active = useAnubis((s) => s.activeWorkspaceId);
  const [editing, setEditing] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ index: number } | null>(null);
  const dragging = useRef<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const sorted = sortedWorkspaces(workspaces);

  const tabEl = (id: string) => bar.current?.querySelector<HTMLElement>(`[data-ws-id="${id}"]`) ?? null;
  const onKey = (e: KeyboardEvent, i: number) => {
    if (editing) return;
    const go = (n: number) => {
      const w = sorted[(n + sorted.length) % sorted.length];
      if (w) tabEl(w.id)?.focus();
    };
    if (e.key === 'ArrowRight') go(i + 1);
    else if (e.key === 'ArrowLeft') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(sorted.length - 1);
    else if (e.key === 'F2') setEditing(sorted[i]!.id);
    else return;
    e.preventDefault();
  };
  const onContext = (e: MouseEvent, ws: Workspace) => {
    e.preventDefault();
    useUi.getState().openContextMenu({
      label: `Workspace “${ws.title}”`,
      x: e.clientX,
      y: e.clientY,
      items: workspaceMenu(ws, () => setEditing(ws.id), () => tabEl(ws.id)?.getBoundingClientRect()),
    });
  };
  const dropIndex = (e: DragEvent, i: number) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientX < r.left + r.width / 2 ? i : i + 1;
  };

  return (
    <div className={isDragRegion(mode) ? 'ws-bar drag' : 'ws-bar'} data-chrome={mode} data-testid="ws-bar">
      <AppMenu />
      <div className="ws-tabs" role="tablist" aria-label="Workspaces" ref={bar}>
        {sorted.map((ws, i) => (
          <WorkspaceTab
            key={ws.id}
            ws={ws}
            index={i}
            active={ws.id === active}
            editing={editing === ws.id}
            dropBefore={drop?.index === i}
            dropAfter={drop?.index === i + 1 && i === sorted.length - 1}
            onDone={(v) => {
              const t = v?.trim();
              if (t && t !== ws.title && TitleSchema.safeParse(t).success) useAnubis.getState().renameWorkspace(ws.id, t);
              setEditing(null);
            }}
            onEdit={() => setEditing(ws.id)}
            onKeyDown={(e) => onKey(e, i)}
            onContextMenu={(e) => onContext(e, ws)}
            onDragStart={(e) => {
              dragging.current = ws.id;
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', ws.title);
            }}
            onDragOver={(e) => {
              if (!dragging.current) return;
              e.preventDefault();
              const index = dropIndex(e, i);
              if (drop?.index !== index) setDrop({ index });
            }}
            onDrop={(e) => {
              e.preventDefault();
              const id = dragging.current;
              if (id) {
                const from = sorted.findIndex((w) => w.id === id);
                const to = dropIndex(e, i);
                useAnubis.getState().moveWorkspace(id, to > from ? to - 1 : to);
              }
              dragging.current = null;
              setDrop(null);
            }}
            onDragEnd={() => {
              dragging.current = null;
              setDrop(null);
            }}
          />
        ))}
        <IconButton icon={Plus} label="New workspace" size="sm" testId="ws-add" onClick={() => useAnubis.getState().addWorkspace()} />
      </div>
      <span className="ws-fill" aria-hidden data-testid="title-drag" />
      {hasCustomButtons(mode) && <WindowButtons />}
    </div>
  );
}

type TabProps = {
  ws: Workspace;
  index: number;
  active: boolean;
  editing: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onDone: (v: string | null) => void;
  onEdit: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onContextMenu: (e: MouseEvent) => void;
  onDragStart: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
};

function WorkspaceTab({ ws, index, active, editing, dropBefore, dropAfter, onDone, onEdit, ...handlers }: TabProps) {
  const { busy, needs } = useCounts(ws.id);
  const jump = index < 9 ? keyLabel(`workspace${index + 1}` as ShortcutId) : '';
  const cls = ['ws-tab', active && 'active', dropBefore && 'drop-before', dropAfter && 'drop-after'].filter(Boolean).join(' ');
  return (
    <div
      role="tab"
      tabIndex={active ? 0 : -1}
      aria-selected={active}
      className={cls}
      title={jump ? `${ws.title} (${jump})` : ws.title}
      draggable={!editing}
      onClick={() => useAnubis.getState().switchWorkspace(ws.id)}
      onDoubleClick={onEdit}
      data-testid="ws-tab"
      data-ws-id={ws.id}
      {...handlers}
    >
      <span className="ws-color" style={{ background: COLOR_HEX[ws.color] }} aria-hidden />
      {editing ? (
        <WorkspaceNameEdit initial={ws.title} onDone={onDone} />
      ) : (
        <span className="ws-title" data-testid="ws-title">
          {ws.title}
        </span>
      )}
      {busy > 0 && (
        <span className="ws-busy" title="busy" data-testid="ws-busy">
          <StatusDot status="busy" /> {busy}
        </span>
      )}
      <Badge count={needs} tone="red" title="windows that need you" testId="ws-needs" />
    </div>
  );
}

function WorkspaceNameEdit({ initial, onDone }: { initial: string; onDone: (v: string | null) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <input
      className="inline-edit ws-edit"
      autoFocus
      value={draft}
      maxLength={60}
      aria-label="Workspace name"
      data-testid="ws-edit"
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onDone(draft)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(draft);
        if (e.key === 'Escape') onDone(null);
      }}
    />
  );
}
