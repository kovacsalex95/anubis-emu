import type { View } from '../../../../shared/state';
import { useAnubis } from '../../store';

/**
 * Shows a view in the sidebar. `toggle`: when that view is already open, collapse the sidebar instead (the
 * activity bar's click; the view shortcuts only show). Sessions also shows the tab in the content area, and Notes the
 * open note (decisions.md "Notes"); the other views leave the content area as it is.
 */
export function showView(view: View, toggle = false): void {
  const st = useAnubis.getState();
  const ui = st.settings?.ui;
  if (!ui) return;
  if (view === 'sessions') st.showContent('tab');
  else if (view === 'notes') st.showContent('note');
  if (toggle && ui.view === view && ui.sidebarOpen) st.setUi({ sidebarOpen: false });
  else st.setUi({ view, sidebarOpen: true });
}

export function toggleSidebar(): void {
  const st = useAnubis.getState();
  const ui = st.settings?.ui;
  if (ui) st.setUi({ sidebarOpen: !ui.sidebarOpen });
}
