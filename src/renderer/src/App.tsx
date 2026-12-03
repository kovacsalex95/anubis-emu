import { useEffect } from 'react';
import { useAnubis } from './store';
import { TabView, revealWindow } from './components/TabView';
import { ColorPopover, ConfirmDialog } from './components/Overlays';
import { newShellWindow } from './actions';
import { useUi } from './ui';
import { NewSessionDialog } from './components/NewSessionDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { ActivityBar } from './components/shell/ActivityBar';
import { Sidebar } from './components/shell/Sidebar';
import { StatusBar } from './components/shell/StatusBar';
import { showView, toggleSidebar } from './components/shell/shellActions';
import { startMetaPolling } from './meta';
import { startJiraPolling } from './jira';
import type { View } from '../../shared/state';

const VIEW_KEYS: Record<string, View> = { '1': 'sessions', '2': 'projects', '3': 'jira' };

/** The app shell: activity bar | sidebar | main, and the status bar under all three. */
export function App() {
  const loaded = useAnubis((s) => s.loaded);
  const tabs = useAnubis((s) => s.tabs);
  const activeTabId = useAnubis((s) => s.activeTabId);
  const dialog = useUi((s) => s.dialog);
  const sidebarOpen = useAnubis((s) => s.settings?.ui.sidebarOpen ?? true);
  const sidebarWidth = useAnubis((s) => s.settings?.ui.sidebarWidth ?? 280);

  useEffect(() => {
    void useAnubis.getState().load();
    const off = window.anubis.state.onWindows((wins) => useAnubis.getState().mergeMainWindows(wins));
    const offStatus = window.anubis.status.onUpdate((m) => useAnubis.getState().setStatuses(m));
    const offReveal = window.anubis.status.onReveal((winId) => revealWindow(winId));
    void window.anubis.status.get().then((m) => useAnubis.getState().setStatuses(m));
    const stopMeta = startMetaPolling();
    const stopJira = startJiraPolling();
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const st = useAnubis.getState();
      const key = e.key.toLowerCase();
      if (e.shiftKey && key === 't') {
        // New session moves here (it was New tab, which is now in the Sessions ⋯ menu).
        e.preventDefault();
        useUi.getState().openDialog('new-session');
      } else if (e.shiftKey && (key === 'n' || key === 'e')) {
        // Ctrl+Shift+N and Ctrl+Shift+E: split right. The terminal's own keys are C, V, F.
        e.preventDefault();
        newShellWindow(undefined, 'right');
      } else if (e.shiftKey && key === 'o') {
        e.preventDefault();
        newShellWindow(undefined, 'below');
      } else if (!e.shiftKey && key === 'b') {
        e.preventDefault();
        toggleSidebar();
      } else if (!e.shiftKey && VIEW_KEYS[e.key]) {
        e.preventDefault();
        showView(VIEW_KEYS[e.key]!);
      } else if (!e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        const i = st.tabs.findIndex((t) => t.id === st.activeTabId);
        const next = st.tabs[(i + (e.key === 'PageDown' ? 1 : -1) + st.tabs.length) % st.tabs.length];
        if (next) {
          e.preventDefault();
          st.setActiveTab(next.id);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      off();
      offStatus();
      offReveal();
      stopMeta();
      stopJira();
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  if (!loaded) return <div className="loading">Loading…</div>;
  return (
    <div
      className={sidebarOpen ? 'app' : 'app sidebar-closed'}
      style={{ gridTemplateColumns: sidebarOpen ? `var(--activity-w) ${sidebarWidth}px minmax(0, 1fr)` : 'var(--activity-w) minmax(0, 1fr)' }}
      data-testid="app"
    >
      <ActivityBar />
      {sidebarOpen && <Sidebar />}
      <main className="main" data-testid="main">
        <div className="tab-stack">
          {tabs.map((t) => (
            <TabView key={t.id} tabId={t.id} visible={t.id === activeTabId} />
          ))}
        </div>
      </main>
      <StatusBar />
      {dialog === 'new-session' && <NewSessionDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      <ColorPopover />
      <ConfirmDialog />
    </div>
  );
}
