import type { View } from '../../../../shared/state';
import { useAnubis } from '../../store';

/**
 * Shows a view in the sidebar. `toggle`: when that view is already open, collapse the sidebar instead (the
 * activity bar's click; the view shortcuts only show).
 */
export function showView(view: View, toggle = false): void {
  const st = useAnubis.getState();
  const ui = st.settings?.ui;
  if (!ui) return;
  if (toggle && ui.view === view && ui.sidebarOpen) st.setUi({ sidebarOpen: false });
  else st.setUi({ view, sidebarOpen: true });
}

export function toggleSidebar(): void {
  const st = useAnubis.getState();
  const ui = st.settings?.ui;
  if (ui) st.setUi({ sidebarOpen: !ui.sidebarOpen });
}
