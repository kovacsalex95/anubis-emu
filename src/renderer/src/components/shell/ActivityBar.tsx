import { Folder, ListTree, Settings, Ticket, type LucideIcon } from 'lucide-react';
import type { View } from '../../../../shared/state';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { Badge } from '../ui';
import { showView } from './shellActions';

const VIEW_ITEMS: { view: View; icon: LucideIcon; label: string; key: string }[] = [
  { view: 'sessions', icon: ListTree, label: 'Sessions', key: 'Ctrl+1' },
  { view: 'projects', icon: Folder, label: 'Projects', key: 'Ctrl+2' },
  { view: 'jira', icon: Ticket, label: 'Jira', key: 'Ctrl+3' },
];

/**
 * The 48 px activity bar: the three views, Settings pinned at the bottom. Sessions shows the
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
            aria-label={`${it.label} (${it.key})`}
            aria-pressed={on}
            title={`${it.label} (${it.key})`}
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
        onClick={() => useUi.getState().openDialog('settings')}
      >
        <Settings size={18} strokeWidth={1.75} aria-hidden />
      </button>
    </nav>
  );
}
