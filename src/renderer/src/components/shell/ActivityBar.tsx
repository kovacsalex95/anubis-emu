import { Briefcase, Folder, ListTree, NotebookPen, Settings, Ticket, type LucideIcon } from 'lucide-react';
import type { View } from '../../../../shared/state';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { Badge } from '../ui';
import { showView } from './shellActions';
import { keyLabel } from '../../platform';
import type { ShortcutId } from '../../../../shared/shortcuts';

const VIEW_ITEMS: { view: View; icon: LucideIcon; label: string; shortcut: ShortcutId }[] = [
  { view: 'sessions', icon: ListTree, label: 'Sessions', shortcut: 'view1' },
  { view: 'projects', icon: Folder, label: 'Projects', shortcut: 'view2' },
  { view: 'jira', icon: Ticket, label: 'Jira', shortcut: 'view3' },
  { view: 'workspace', icon: Briefcase, label: 'Workspace', shortcut: 'view4' },
  { view: 'notes', icon: NotebookPen, label: 'Notes', shortcut: 'view5' },
];

/**
 * The 48 px activity bar: the views, Settings pinned at the bottom. Sessions shows the
 * needs-you count (red), Projects the ready-jobs count (blue). Clicking the open view's icon collapses the sidebar.
 */
export function ActivityBar() {
  const ui = useAnubis((s) => s.settings?.ui);
  const needs = useAnubis((s) => s.windows.filter((w) => s.statuses[w.id]?.status === 'needs-you').length);
  const jobs = useUi((s) => s.jobsReady.count);
  return (
    <nav className="activity" aria-label="Views">
      {VIEW_ITEMS.map((it) => {
        const on = ui?.view === it.view && ui.sidebarOpen;
        return (
          <button
            key={it.view}
            type="button"
            className={on ? 'act on' : 'act'}
            aria-label={`${it.label} (${keyLabel(it.shortcut)})`}
            aria-pressed={on}
            title={`${it.label} (${keyLabel(it.shortcut)})`}
            data-testid={`view-${it.view}`}
            onClick={() => showView(it.view, true)}
          >
            <it.icon size={18} strokeWidth={1.75} aria-hidden />
            {it.view === 'sessions' && <Badge count={needs} tone="red" title="windows that need you" testId="act-needs" />}
            {it.view === 'projects' && <Badge count={jobs} tone="blue" title="jobs ready to launch" testId="act-jobs" />}
          </button>
        );
      })}
      <span className="act-spacer" />
      <button
        type="button"
        className="act"
        aria-label="Settings"
        title="Settings"
        data-testid="open-settings"
        onClick={() => useUi.getState().openSettings()}
      >
        <Settings size={18} strokeWidth={1.75} aria-hidden />
      </button>
    </nav>
  );
}
