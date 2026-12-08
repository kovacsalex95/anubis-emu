import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Columns2, CornerUpLeft, FolderInput, Info, Palette, Pencil, Play, Plus, RotateCcw, SquarePlus, SquareTerminal, Trash2, Unlink, X, Link } from 'lucide-react';
import { TitleSchema, type Tab } from '../../../../shared/state';
import { buildTree, ghostLabel, type GhostNode, type TabNode, type Tree, type WinNode } from '../../../../shared/sessionsTree';
import { COLOR_HEX } from '../../colors';
import { useShallow } from 'zustand/react/shallow';
import { activeWorkspaceTabs, useAnubis } from '../../store';
import { useUi, anchorUnder } from '../../ui';
import { closeTabAsked, closeWindowAsked, newShellPane } from '../../actions';
import { canResume, resumeAllInTab, resumeWindow } from '../../resume';
import { revealWindow } from '../../components/TabView';
import { Badge, IconButton, KeyTag, Menu, Row, StatusDot, statusText, useNow, type MenuItem } from '../../components/ui';
import { closedSet, useReadyJobs } from './jobs';
import { toggleAutoName } from '../../components/PaneHeader';
import { useRenaming } from '../../autoNames';
import { dismissJob, launchJob, moveTabToWorkspaceMenu, moveToNewTab, moveToTab, newShellInTab, setParent, showPromptPath, splitAsWorker, writeOrder, writeTabOrder } from './treeActions';
import { labelWithKey } from '../../platform';

/** A visible row of the tree, in display order (keyboard navigation and ARIA levels). */
type Item =
  | { id: string; kind: 'tab'; node: TabNode; depth: 0; parentId: null; expandable: boolean; expanded: boolean }
  | { id: string; kind: 'win'; node: WinNode; depth: number; parentId: string; expandable: boolean; expanded: boolean }
  | { id: string; kind: 'ghost'; node: GhostNode; depth: number; parentId: string; expandable: false; expanded: false }
  | { id: string; kind: 'group'; tabId: string | null; ghosts: GhostNode[]; depth: number; parentId: string | null; expandable: true; expanded: boolean }
  /** A tab's last row, "+ Shell" (decisions.md "+ Shell is a row of its tab"). */
  | { id: string; kind: 'add'; tabId: string; depth: 1; parentId: string; expandable: false; expanded: false };

const PSEUDO = 'ready:pseudo';
const winCollapseKey = (id: string) => `sessions:${id}`;

function flatten(tree: Tree, collapsed: Set<string>): Item[] {
  const out: Item[] = [];
  const walk = (n: WinNode | GhostNode, depth: number, parentId: string) => {
    if (n.kind === 'ghost') {
      out.push({ id: `g:${n.job.file}`, kind: 'ghost', node: n, depth, parentId, expandable: false, expanded: false });
      return;
    }
    const expandable = n.children.length > 0;
    const expanded = expandable && !collapsed.has(winCollapseKey(n.win.id));
    out.push({ id: n.win.id, kind: 'win', node: n, depth, parentId, expandable, expanded });
    if (expanded) for (const c of n.children) walk(c, depth + 1, n.win.id);
  };
  for (const t of tree.tabs) {
    // Every tab has at least its "+ Shell" row, so every tab can be collapsed and opened again.
    const expandable = true;
    const expanded = !t.tab.collapsed;
    out.push({ id: `t:${t.tab.id}`, kind: 'tab', node: t, depth: 0, parentId: null, expandable, expanded });
    if (!expanded) continue;
    for (const c of t.children) walk(c, 1, `t:${t.tab.id}`);
    if (t.ready.length) {
      const gid = `ready:${t.tab.id}`;
      const open = !collapsed.has(`sessions:${gid}`);
      out.push({ id: gid, kind: 'group', tabId: t.tab.id, ghosts: t.ready, depth: 1, parentId: `t:${t.tab.id}`, expandable: true, expanded: open });
      if (open) for (const g of t.ready) walk(g, 2, gid);
    }
    out.push({ id: `add:${t.tab.id}`, kind: 'add', tabId: t.tab.id, depth: 1, parentId: `t:${t.tab.id}`, expandable: false, expanded: false });
  }
  if (tree.pseudo.length) {
    const open = !collapsed.has(`sessions:${PSEUDO}`);
    out.push({ id: PSEUDO, kind: 'group', tabId: null, ghosts: tree.pseudo, depth: 0, parentId: null, expandable: true, expanded: open });
    if (open) for (const g of tree.pseudo) walk(g, 1, PSEUDO);
  }
  return out;
}

type Drop = { id: string; where: 'before' | 'after' | 'into' } | null;

/** The Sessions tree: tabs → orchestrators → workers, ghosts for ready jobs. */
export function SessionsTree() {
  // Only the shown workspace's tabs (the one workspace filter; windows follow their tabs).
  const tabs = useAnubis(useShallow(activeWorkspaceTabs));
  const windows = useAnubis((s) => s.windows);
  const statuses = useAnubis((s) => s.statuses);
  const exited = useAnubis((s) => s.exited);
  const collapsedGroups = useAnubis((s) => s.settings?.ui.collapsedGroups);
  const jobs = useReadyJobs((s) => s.jobs);
  const activeWinId = useAnubis((s) => s.activeWinId);
  const activeTabId = useAnubis((s) => s.activeTabId);

  const closed = useMemo(() => closedSet({ windows, statuses, exited }), [windows, statuses, exited]);
  const tree = useMemo(() => buildTree({ tabs, windows, closed, jobs }), [tabs, windows, closed, jobs]);
  const collapsed = useMemo(() => new Set(collapsedGroups ?? []), [collapsedGroups]);
  const items = useMemo(() => flatten(tree, collapsed), [tree, collapsed]);

  const [cursor, setCursor] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const dragging = useRef<{ kind: 'win' | 'tab'; id: string } | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());

  // The roving tab stop follows the focused window when the cursor is not on a visible row.
  const current = items.find((i) => i.id === cursor)?.id ?? items.find((i) => i.id === activeWinId)?.id ?? items[0]?.id ?? null;

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setCursor(id);
    requestAnimationFrame(() => rows.current.get(id)?.focus());
  };

  const toggleCollapse = (it: Item, open: boolean) => {
    if (it.kind === 'tab') return useAnubis.getState().setTabCollapsed(it.node.tab.id, !open);
    const key = it.kind === 'group' ? `sessions:${it.id}` : winCollapseKey(it.id);
    const list = (useAnubis.getState().settings?.ui.collapsedGroups ?? []).filter((k) => k !== key);
    useAnubis.getState().setUi({ collapsedGroups: open ? list : [...list, key].slice(-200) });
  };

  const activate = (it: Item) => {
    if (it.kind === 'tab') useAnubis.getState().setActiveTab(it.node.tab.id);
    else if (it.kind === 'win') revealWindow(it.node.win.id);
    else if (it.kind === 'ghost' && !it.node.job.error) void launchJob(it.node);
    else if (it.kind === 'group') toggleCollapse(it, !it.expanded);
    else if (it.kind === 'add') newShellInTab(it.tabId);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>, it: Item) => {
    if (e.target !== e.currentTarget || editing) return;
    const idx = items.findIndex((i) => i.id === it.id);
    const k = e.key;
    if (k === 'ArrowDown') focusRow(items[idx + 1]?.id);
    else if (k === 'ArrowUp') focusRow(items[idx - 1]?.id);
    else if (k === 'Home') focusRow(items[0]?.id);
    else if (k === 'End') focusRow(items[items.length - 1]?.id);
    else if (k === 'ArrowRight') {
      if (it.expandable && !it.expanded) toggleCollapse(it, true);
      else if (it.expandable) focusRow(items[idx + 1]?.id);
    } else if (k === 'ArrowLeft') {
      if (it.expandable && it.expanded) toggleCollapse(it, false);
      else if (it.parentId) focusRow(it.parentId);
    } else if (k === 'Enter' || (k === ' ' && it.kind === 'add')) activate(it);
    else if (k === 'F2' && (it.kind === 'tab' || it.kind === 'win')) setEditing(it.id);
    else if (k === 'Delete') {
      if (it.kind === 'win') closeWindowAsked(it.node.win.id);
      else if (it.kind === 'tab') closeTabAsked(it.node.tab.id);
      else if (it.kind === 'ghost') dismissJob(it.node);
    } else return;
    e.preventDefault();
  };

  // --- drag: within a level to reorder; onto an orchestrator to set the parent; onto a tab to move or clear ---
  const siblingsOf = (it: Item): string[] =>
    items.filter((x) => x.kind === it.kind && x.parentId === it.parentId && x.depth === it.depth).map((x) => x.id);

  const isDescendant = (maybeChild: string, ancestor: string): boolean => {
    let cur = windows.find((w) => w.id === maybeChild);
    const seen = new Set<string>();
    while (cur) {
      const p = items.find((i) => i.id === cur!.id)?.parentId;
      if (!p || seen.has(p)) return false;
      if (p === ancestor) return true;
      seen.add(p);
      cur = windows.find((w) => w.id === p);
    }
    return false;
  };

  const dropFor = (e: DragEvent<HTMLDivElement>, it: Item): Drop => {
    const d = dragging.current;
    if (!d) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (d.kind === 'tab') {
      if (it.kind !== 'tab' || it.id === `t:${d.id}`) return null;
      return { id: it.id, where: y < 0.5 ? 'before' : 'after' };
    }
    if (it.kind === 'tab') return { id: it.id, where: 'into' };
    if (it.kind !== 'win' || it.id === d.id || isDescendant(it.id, d.id)) return null;
    const role = it.node.role.role;
    const canParent = role === 'orch' || role === 'meta';
    const dragged = items.find((x) => x.id === d.id);
    const sibling = !!dragged && dragged.parentId === it.parentId && dragged.depth === it.depth;
    if (canParent && (!sibling || (y > 0.3 && y < 0.7))) return { id: it.id, where: 'into' };
    if (sibling) return { id: it.id, where: y < 0.5 ? 'before' : 'after' };
    return null;
  };

  const onDrop = (it: Item, where: 'before' | 'after' | 'into') => {
    const d = dragging.current;
    dragging.current = null;
    setDrop(null);
    if (!d) return;
    if (d.kind === 'tab' && it.kind === 'tab') {
      const ids = siblingsOf(it).map((x) => x.slice(2)).filter((x) => x !== d.id);
      const at = ids.indexOf(it.node.tab.id) + (where === 'after' ? 1 : 0);
      ids.splice(at, 0, d.id);
      return writeTabOrder(ids);
    }
    if (it.kind === 'tab') {
      const w = windows.find((x) => x.id === d.id);
      if (!w) return;
      if (w.tabId !== it.node.tab.id) moveToTab(d.id, it.node.tab.id);
      else setParent(d.id, null);
      return;
    }
    if (it.kind !== 'win') return;
    if (where === 'into') return setParent(d.id, it.node.win.id);
    const ids = siblingsOf(it).filter((x) => x !== d.id);
    ids.splice(ids.indexOf(it.id) + (where === 'after' ? 1 : 0), 0, d.id);
    writeOrder(ids);
  };

  const dnd = (it: Item) => ({
    draggable: (it.kind === 'win' || it.kind === 'tab') && editing !== it.id,
    onDragStart: (e: DragEvent<HTMLDivElement>) => {
      if (it.kind !== 'win' && it.kind !== 'tab') return;
      dragging.current = { kind: it.kind, id: it.kind === 'tab' ? it.node.tab.id : it.id };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', it.id);
    },
    onDragEnd: () => {
      dragging.current = null;
      setDrop(null);
    },
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      const d = dropFor(e, it);
      if (!d) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (drop?.id !== d.id || drop.where !== d.where) setDrop(d);
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && drop?.id === it.id) setDrop(null);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const d = dropFor(e, it);
      e.preventDefault();
      if (d) onDrop(it, d.where);
      else setDrop(null);
    },
  });

  useEffect(() => {
    if (editing && !items.some((i) => i.id === editing)) setEditing(null);
  }, [items, editing]);

  const common = (it: Item, idx: number) => {
    const level = items.filter((x) => x.parentId === it.parentId && x.depth === it.depth);
    return {
      ref: (el: HTMLDivElement | null) => {
        if (el) rows.current.set(it.id, el);
        else rows.current.delete(it.id);
      },
      role: 'treeitem',
      'aria-level': it.depth + 1,
      'aria-setsize': level.length,
      'aria-posinset': level.indexOf(it) + 1,
      ...(it.expandable ? { 'aria-expanded': it.expanded } : {}),
      tabIndex: it.id === current ? 0 : -1,
      onFocus: () => setCursor(it.id),
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => onKey(e, it),
      'data-drop': drop?.id === it.id ? drop.where : undefined,
      'data-idx': idx,
      ...dnd(it),
    };
  };

  return (
    <div className="view-body s-tree" role="tree" aria-label="Sessions" data-testid="sessions-view">
      {items.map((it, idx) => {
        const props = common(it, idx);
        if (it.kind === 'tab')
          return (
            <TabRow
              key={it.id}
              item={it}
              props={props}
              active={activeTabId === it.node.tab.id}
              editing={editing === it.id}
              onEdit={(on) => setEditing(on ? it.id : null)}
              onToggle={() => toggleCollapse(it, !it.expanded)}
            />
          );
        if (it.kind === 'win')
          return (
            <WinRow
              key={it.id}
              item={it}
              props={props}
              focused={activeWinId === it.id && activeTabId === it.node.win.tabId}
              editing={editing === it.id}
              onEdit={(on) => setEditing(on ? it.id : null)}
              onToggle={() => toggleCollapse(it, !it.expanded)}
              tabs={tabs}
              windows={tree}
            />
          );
        if (it.kind === 'group')
          return (
            <Row key={it.id} level={clampLevel(it.depth)} dim testId="ready-group" className="s-group-row" onClick={() => toggleCollapse(it, !it.expanded)} {...props}>
              <Chevron open={it.expanded} />
              <span className="row-name s-group-label">Ready jobs</span>
              <Badge count={it.ghosts.filter((g) => !g.job.error).length} tone="blue" title="ready jobs" />
            </Row>
          );
        if (it.kind === 'add')
          return (
            <Row key={it.id} level={1} testId="tab-new-shell" data-tab-id={it.tabId} className="s-add" aria-label="New shell in this tab" title={labelWithKey('New shell in this tab, split right', 'splitRight')} onClick={() => activate(it)} {...props}>
              <span className="s-chev" aria-hidden />
              {/* Quiet text that turns into a button on hover; the row itself is the tree item that takes the click and keys. */}
              <span className="btn sv-btn s-add-btn" aria-hidden>
                <SquarePlus size={14} aria-hidden /> Shell
              </span>
            </Row>
          );
        return <GhostRow key={it.id} item={it} props={props} />;
      })}
    </div>
  );
}

function clampLevel(depth: number): 0 | 1 | 2 | 3 {
  return Math.max(0, Math.min(3, depth)) as 0 | 1 | 2 | 3;
}

function Chevron({ open, onClick, hidden }: { open: boolean; onClick?: () => void; hidden?: boolean }) {
  if (hidden) return <span className="s-chev" aria-hidden />;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <span
      className="s-chev"
      aria-hidden
      onClick={(e) => {
        if (!onClick) return;
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon size={14} strokeWidth={1.75} />
    </span>
  );
}

function InlineEdit({ initial, label, onDone }: { initial: string; label: string; onDone: (value: string | null) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <input
      className="inline-edit"
      autoFocus
      value={draft}
      maxLength={60}
      aria-label={label}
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

type RowProps = Record<string, unknown>;

/**
 * Double-click anywhere on a row (not on its buttons) opens the name-and-colour editor under the row. A window row's
 * first click has already revealed the window.
 */
function editOnDoubleClick(kind: 'tab' | 'win', id: string) {
  return (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input')) return;
    useUi.getState().openEdit({ kind, id, ...anchorUnder(e.currentTarget) });
  };
}

function colorAt(kind: 'tab' | 'win', id: string, selector: string) {
  const r = document.querySelector(selector)?.getBoundingClientRect();
  useUi.getState().openColor({ kind, id, x: (r?.left ?? 60) + 20, y: (r?.bottom ?? 60) + 4 });
}

function TabRow({
  item,
  props,
  active,
  editing,
  onEdit,
  onToggle,
}: {
  item: Extract<Item, { kind: 'tab' }>;
  props: RowProps;
  active: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onToggle: () => void;
}) {
  const tab = item.node.tab;
  useRenaming('tab', tab.id, editing);
  const needs = useAnubis((s) => s.windows.filter((w) => w.tabId === tab.id && s.statuses[w.id]?.status === 'needs-you').length);
  const resumable = useAnubis((s) => s.windows.filter((w) => w.tabId === tab.id && canResume(w, s.statuses[w.id], !!s.exited[w.id])).length);
  const done = (v: string | null) => {
    const t = v?.trim();
    if (t && TitleSchema.safeParse(t).success) useAnubis.getState().renameTab(tab.id, t);
    onEdit(false);
  };
  const items: MenuItem[] = [
    { label: 'Rename', icon: Pencil, hint: 'F2', onSelect: () => onEdit(true) },
    { label: 'Automatic name', checked: !!tab.titleAuto, testId: 'tab-auto-name', onSelect: () => toggleAutoName('tab', tab.id, !tab.titleAuto) },
    { label: 'Colour', icon: Palette, onSelect: () => colorAt('tab', tab.id, `[data-testid="tab"][data-tab-id="${tab.id}"]`) },
    {
      label: 'New session here',
      icon: Plus,
      onSelect: () => {
        useAnubis.getState().setActiveTab(tab.id);
        useUi.getState().openDialog('new-session');
      },
    },
    { label: 'New shell here', icon: SquareTerminal, onSelect: () => void newShellPane(tab.id, 'right') },
    {
      label: 'Move to workspace…',
      icon: FolderInput,
      testId: 'move-to-workspace',
      onSelect: () => moveTabToWorkspaceMenu(tab.id, document.querySelector(`[data-testid="tab"][data-tab-id="${tab.id}"]`)?.getBoundingClientRect()),
    },
    {
      label: resumable ? `Resume all in tab (${resumable})` : 'Resume all in tab',
      icon: RotateCcw,
      disabled: !resumable,
      testId: 'resume-all',
      onSelect: async () => {
        const res = await resumeAllInTab(tab.id);
        if (res.failed.length) useUi.getState().ask({ title: 'Some windows were not resumed', body: res.failed, actions: [] });
      },
    },
    'separator',
    { label: 'Close tab', icon: X, danger: true, hint: 'Del', onSelect: () => closeTabAsked(tab.id) },
  ];
  return (
    <Row
      strong
      selected={false}
      aria-current={active ? 'true' : undefined}
      aria-label={tab.title}
      testId="tab"
      data-tab-id={tab.id}
      className={active ? 's-tab active' : 's-tab'}
      onClick={() => useAnubis.getState().setActiveTab(tab.id)}
      onDoubleClick={editOnDoubleClick('tab', tab.id)}
      title="Double-click to edit its name and colour"
      actions={<Menu label={`Tab “${tab.title}”`} size="sm" testId="tab-more" items={items} />}
      {...props}
    >
      <Chevron open={item.expanded} onClick={onToggle} hidden={!item.expandable} />
      <span className="tab-bar" style={{ background: COLOR_HEX[tab.color] }} aria-hidden />
      {editing ? (
        <InlineEdit initial={tab.title} label="Tab name" onDone={done} />
      ) : (
        <span className="row-name tab-title">{tab.title}</span>
      )}
      {tab.projectKey && <KeyTag>{tab.projectKey}</KeyTag>}
      <Badge count={needs} tone="red" title="windows that need you" testId="tab-badge" />
    </Row>
  );
}

function WinRow({
  item,
  props,
  focused,
  editing,
  onEdit,
  onToggle,
  tabs,
  windows: tree,
}: {
  item: Extract<Item, { kind: 'win' }>;
  props: RowProps;
  focused: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onToggle: () => void;
  tabs: Tab[];
  windows: Tree;
}) {
  const { win, role, label, lifted } = item.node;
  useRenaming('win', win.id, editing);
  const info = useAnubis((s) => s.statuses[win.id]);
  const resumable = useAnubis((s) => canResume(s.windows.find((w) => w.id === win.id), s.statuses[win.id], !!s.exited[win.id]));
  const now = useNow();
  const status = info?.status ?? (win.kind === 'shell' ? 'shell' : 'unknown');
  const text = statusText(info, now);
  const isOrch = role.role === 'orch' || role.role === 'meta';

  const done = (v: string | null) => {
    const t = v?.trim();
    if (t && TitleSchema.safeParse(t).success) useAnubis.getState().renameWindow(win.id, t);
    onEdit(false);
  };

  // Possible parents: the orchestrators (and META) of the same tab, not this window or one of its children.
  const parents: WinNode[] = [];
  const collect = (n: WinNode | GhostNode, under: boolean) => {
    if (n.kind !== 'win') return;
    const inside = under || n.win.id === win.id;
    if (!inside && n.win.tabId === win.tabId && (n.role.role === 'orch' || n.role.role === 'meta') && n.win.id !== win.parentWinId) parents.push(n);
    n.children.forEach((c) => collect(c, inside));
  };
  tree.tabs.forEach((t) => t.children.forEach((c) => collect(c, false)));

  const menu: MenuItem[] = [
    { label: 'Rename', icon: Pencil, hint: 'F2', onSelect: () => onEdit(true) },
    { label: 'Automatic name', checked: !!win.titleAuto, testId: 'win-auto-name', onSelect: () => toggleAutoName('win', win.id, !win.titleAuto) },
    { label: 'Colour', icon: Palette, onSelect: () => colorAt('win', win.id, `[data-testid="session-win"][data-win-id="${win.id}"]`) },
    ...(isOrch ? [{ label: 'Split as worker', icon: Columns2, testId: 'split-as-worker', onSelect: () => splitAsWorker(win.id) } as MenuItem] : []),
    'separator',
    ...parents.map((p): MenuItem => ({ label: `Set parent: ${p.label}`, icon: Link, testId: 'set-parent', onSelect: () => setParent(win.id, p.win.id) })),
    ...(win.parentWinId ? [{ label: 'Clear parent', icon: Unlink, testId: 'clear-parent', onSelect: () => setParent(win.id, null) } as MenuItem] : []),
    ...tabs
      .filter((t) => t.id !== win.tabId)
      .map((t): MenuItem => ({ label: `Move to “${t.title}”`, icon: FolderInput, testId: 'move-to-tab', onSelect: () => moveToTab(win.id, t.id) })),
    { label: 'Move to a new tab', icon: FolderInput, onSelect: () => moveToNewTab(win.id) },
    'separator',
    { label: 'Close', icon: X, danger: true, hint: 'Del', onSelect: () => closeWindowAsked(win.id) },
  ];

  return (
    <Row
      level={clampLevel(item.depth)}
      selected={focused}
      testId="session-win"
      data-win-id={win.id}
      data-role={role.role}
      aria-selected={focused}
      aria-label={win.title}
      onClick={() => revealWindow(win.id)}
      onDoubleClick={editOnDoubleClick('win', win.id)}
      title={`${win.title}\n${win.cwd}${lifted ? '\n(its orchestrator has ended: shown at the tab level)' : ''}`}
      actions={
        <>
          {resumable && <IconButton icon={RotateCcw} size="sm" label="Resume" testId="tree-resume" onClick={(e) => (e.stopPropagation(), void resumeWindow(win.id))} />}
          <IconButton icon={X} size="sm" label="Close" testId="tree-close" onClick={(e) => (e.stopPropagation(), closeWindowAsked(win.id))} />
          <Menu label={`Window “${win.title}”`} size="sm" testId="win-more" items={menu} />
        </>
      }
      {...props}
    >
      <Chevron open={item.expanded} onClick={onToggle} hidden={!item.expandable} />
      {win.color && <span className="tab-bar small" style={{ background: COLOR_HEX[win.color] }} aria-hidden />}
      <StatusDot status={status} />
      {editing ? (
        <InlineEdit initial={win.title} label="Window name" onDone={done} />
      ) : (
        <span className="row-name">{label}</span>
      )}
      {lifted && <CornerUpLeft size={12} className="s-lifted" aria-label="parent ended" />}
      {text && <span className={status === 'needs-you' ? 'row-meta needs' : 'row-meta'}>{text}</span>}
    </Row>
  );
}

function GhostRow({ item, props }: { item: Extract<Item, { kind: 'ghost' }>; props: RowProps }) {
  const g = item.node;
  const job = g.job;
  const [busy, setBusy] = useState(false);
  const meta: ReactNode = job.error ? (
    <span className="row-meta needs" title={job.error}>
      {job.error}
    </span>
  ) : job.note ? (
    <span className="row-meta s-note" title={job.note}>
      {job.note}
    </span>
  ) : null;
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await launchJob(g);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row
      level={clampLevel(item.depth)}
      dim
      testId="ghost"
      data-file={job.file}
      data-waiting={g.waiting ? 'true' : undefined}
      className={g.waiting ? 's-ghost waiting' : 's-ghost'}
      aria-label={`Ready job ${job.name}`}
      title={[job.name, job.note, job.after ? `after ${job.after}` : null, job.promptPath, job.error].filter(Boolean).join('\n')}
      actions={
        <Menu
          label={`Ready job “${job.name}”`}
          size="sm"
          testId="ghost-more"
          items={[
            { label: 'Show the prompt path', icon: Info, onSelect: () => showPromptPath(g) },
            { label: 'Dismiss', icon: Trash2, danger: true, hint: 'Del', testId: 'ghost-dismiss', onSelect: () => dismissJob(g) },
          ]}
        />
      }
      {...props}
    >
      <span className="s-chev" aria-hidden />
      <StatusDot status="ghost" title="ready job" />
      <span className="row-name">{ghostLabel(job)}</span>
      {meta}
      {!job.error && (
        <button
          type="button"
          className={g.waiting ? 's-launch anyway' : 's-launch'}
          data-testid="ghost-launch"
          disabled={busy}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            void go();
          }}
        >
          <Play size={11} strokeWidth={2} aria-hidden />
          {g.waiting ? 'Launch anyway' : 'Launch'}
        </button>
      )}
    </Row>
  );
}
