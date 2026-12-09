import { useEffect } from 'react';
import { useAnubis } from './store';
import { TabView, revealWindow } from './components/TabView';
import { ColorPopover, ConfirmDialog, ContextMenuHost, ItemEditPopover } from './components/Overlays';
import { ClaudeCodeDialog } from './components/ClaudeCodeDialog';
import { CommandPalette } from './components/CommandPalette';
import { ResumeBanner } from './components/ResumeBanner';
import { SHORTCUT_ACTIONS } from './commands';
import { useUi } from './ui';
import { NewSessionDialog } from './components/NewSessionDialog';
import { WorkspaceItemsDialog } from './components/WorkspaceItemsDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { FirstRunDialog } from './components/settings/FirstRunDialog';
import { ImportDialog } from './components/projects/ImportDialog';
import { ProjectDialog } from './components/projects/ProjectDialog';
import { ProviderImportDialog } from './components/projects/ProviderImportDialog';
import { Toolbar } from './components/toolbar/Toolbar';
import { WorkspaceBar } from './components/shell/WorkspaceBar';
import { newShellPane } from './actions';
import { startProjectsSync } from './projects';
import { startProviders } from './providers';
import { startPanePoll } from './panePoll';
import { ActivityBar } from './components/shell/ActivityBar';
import { Sidebar } from './components/shell/Sidebar';
import { StatusBar } from './components/shell/StatusBar';
import { startMetaPolling } from './meta';
import { startFollowingOrchestrators } from './workspaceItems';
import { startJiraPolling } from './jira';
import { shortcutOf } from './platform';
import { applyTerminalSettings } from './terminals';
import { NoteView } from './components/notes/NoteView';
import { newScratch } from './notes';

/** The Notes view's content area when the workspace has no open note. */
function NoNote({ workspaceId }: { workspaceId: string }) {
  return (
    <div className="ws-empty" data-testid="note-empty">
      <p>No note open. Pick one on the left, or start a new one.</p>
      <div className="ws-empty-actions">
        <button className="btn" data-testid="note-empty-new" onClick={() => void newScratch(workspaceId)}>
          New note
        </button>
      </div>
    </div>
  );
}

/** A workspace with no tab yet (new, or its last tab was closed). */
function EmptyWorkspace() {
  return (
    <div className="ws-empty" data-testid="ws-empty">
      <p>No tabs in this workspace.</p>
      <div className="ws-empty-actions">
        <button className="btn" data-testid="ws-empty-shell" onClick={() => void newShellPane()}>
          New shell
        </button>
        <button className="btn" data-testid="ws-empty-session" onClick={() => useUi.getState().openDialog('new-session')}>
          New session
        </button>
        <button className="btn" data-testid="ws-empty-items" onClick={() => useUi.getState().openItems({ workspaceId: useAnubis.getState().activeWorkspaceId, section: 'projects' })}>
          Add projects, folders, Jira…
        </button>
      </div>
    </div>
  );
}

/** The app shell: activity bar | sidebar | main, and the status bar under all three. */
export function App() {
  const loaded = useAnubis((s) => s.loaded);
  const tabs = useAnubis((s) => s.tabs);
  const activeTabId = useAnubis((s) => s.activeTabId);
  const workspaceId = useAnubis((s) => s.activeWorkspaceId);
  /** The workspace's open note (decisions.md "Notes"), shown in place of its tab when the content area shows notes. */
  const openNote = useAnubis((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.openNote ?? null);
  const showNotes = useAnubis((s) => s.content === 'note');
  const dialog = useUi((s) => s.dialog);
  const sidebarOpen = useAnubis((s) => s.settings?.ui.sidebarOpen ?? true);
  const sidebarWidth = useAnubis((s) => s.settings?.ui.sidebarWidth ?? 280);
  const noRoots = useAnubis((s) => (s.settings?.workspaceRoots.length ?? 1) === 0);

  useEffect(() => {
    void useAnubis.getState().load();
    const off = window.anubis.state.onWindows((wins) => useAnubis.getState().mergeMainWindows(wins));
    const offStatus = window.anubis.status.onUpdate((m) => useAnubis.getState().setStatuses(m));
    const offReveal = window.anubis.status.onReveal((winId) => revealWindow(winId));
    void window.anubis.status.get().then((m) => useAnubis.getState().setStatuses(m));
    const stopMeta = startMetaPolling();
    const stopJira = startJiraPolling();
    const stopProjects = startProjectsSync();
    const stopProviders = startProviders();
    const stopPanePoll = startPanePoll();
    const stopFollow = startFollowingOrchestrators();
    // App shortcuts (src/shared/shortcuts.ts). A focused terminal swallows the same keys (terminals.ts), so none
    // reaches the shell. Copy, paste and find belong to the focused terminal or input and are not handled here.
    const onKey = (e: KeyboardEvent) => {
      const id = shortcutOf(e);
      if (!id) return;
      const run = SHORTCUT_ACTIONS[id];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey, true);
    const offTerminal = useAnubis.subscribe((s, prev) => {
      if (s.settings && s.settings.terminal !== prev.settings?.terminal) applyTerminalSettings(s.settings.terminal);
    });
    return () => {
      off();
      offStatus();
      offReveal();
      stopMeta();
      stopJira();
      stopProjects();
      stopProviders();
      stopPanePoll();
      stopFollow();
      window.removeEventListener('keydown', onKey, true);
      offTerminal();
    };
  }, []);

  if (!loaded) return <div className="loading">Loading…</div>;
  return (
    <div
      className={sidebarOpen ? 'app' : 'app sidebar-closed'}
      style={{ gridTemplateColumns: sidebarOpen ? `var(--activity-w) ${sidebarWidth}px minmax(0, 1fr)` : 'var(--activity-w) minmax(0, 1fr)' }}
      data-testid="app"
    >
      <WorkspaceBar />
      <ActivityBar />
      {sidebarOpen && <Sidebar />}
      <main className="main" data-testid="main">
        <Toolbar />
        <ResumeBanner />
        {/* Every workspace's tabs stay mounted (their shells keep running); only the shown tab is visible, unless the
            content area shows notes: the open note, or a hint when there is none. */}
        <div className="tab-stack">
          {tabs.map((t) => (
            <TabView key={t.id} tabId={t.id} visible={t.id === activeTabId && !showNotes} />
          ))}
          {activeTabId === null && !showNotes && <EmptyWorkspace />}
          {showNotes && (openNote ? <NoteView workspaceId={workspaceId} name={openNote} /> : <NoNote workspaceId={workspaceId} />)}
        </div>
      </main>
      <StatusBar />
      {dialog === 'new-session' && <NewSessionDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'palette' && <CommandPalette />}
      {dialog === 'project' && <ProjectDialog />}
      {dialog === 'import' && <ImportDialog />}
      {dialog === 'provider-import' && <ProviderImportDialog />}
      {dialog === 'workspace-items' && <WorkspaceItemsDialog />}
      {noRoots && <FirstRunDialog />}
      <ContextMenuHost />
      <ColorPopover />
      <ItemEditPopover />
      <ClaudeCodeDialog />
      <ConfirmDialog />
    </div>
  );
}
