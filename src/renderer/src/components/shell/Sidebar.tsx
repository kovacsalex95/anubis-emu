import { useRef } from 'react';
import { SIDEBAR_MAX, SIDEBAR_MIN } from '../../../../shared/state';
import { useAnubis } from '../../store';
import { SessionsView } from '../../views/SessionsView';
import { ProjectsView } from '../../views/ProjectsView';
import { JiraView } from '../../views/JiraView';
import { WorkspaceView } from '../../views/WorkspaceView';
import { NotesView } from '../../views/NotesView';

/**
 * The sidebar container: one view at a time, resizable 220–420 px by its right edge (remembered in
 * `settings.ui.sidebarWidth`). Each view draws its own header (SectionHeader) and body; this file only picks one.
 */
export function Sidebar() {
  const view = useAnubis((s) => s.settings?.ui.view ?? 'sessions');
  const width = useAnubis((s) => s.settings?.ui.sidebarWidth ?? 280);
  const drag = useRef<{ x: number; w: number } | null>(null);

  const setWidth = (w: number, local = false) =>
    useAnubis.getState().setUi({ sidebarWidth: Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w))) }, { local });

  return (
    <aside className="sidebar" data-testid="sidebar" data-view={view}>
      {view === 'sessions' && <SessionsView />}
      {view === 'projects' && <ProjectsView />}
      {view === 'jira' && <JiraView />}
      {view === 'workspace' && <WorkspaceView />}
      {view === 'notes' && <NotesView />}
      <div
        className="sidebar-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Sidebar width"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={width}
        tabIndex={0}
        data-testid="sidebar-handle"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, w: width };
        }}
        onPointerMove={(e) => {
          if (drag.current) setWidth(drag.current.w + e.clientX - drag.current.x, true);
        }}
        onPointerUp={() => {
          if (!drag.current) return;
          drag.current = null;
          useAnubis.getState().commitUi();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setWidth(width - 16);
          else if (e.key === 'ArrowRight') setWidth(width + 16);
          else return;
          e.preventDefault();
        }}
      />
    </aside>
  );
}
