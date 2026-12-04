import { Plus, RefreshCw, SquarePlus, SquareTerminal } from 'lucide-react';
import { useUi } from '../ui';
import { newShellWindow, newTabWithShell } from '../actions';
import { Menu, SectionHeader } from '../components/ui';
import { SessionsTree } from './sessions/SessionsTree';
import { WorkspaceItemsPanel } from './sessions/WorkspaceItemsPanel';
import { startReadyJobs } from './sessions/jobs';
import { labelWithKey } from '../platform';

// App-level: the ready jobs feed the status bar and the Projects badge whichever view is open.
startReadyJobs();

/** The Sessions view: the header, then the tree. */
export function SessionsView() {
  return (
    <>
      <SectionHeader title="Sessions">
        <Menu
          label="More"
          testId="sessions-more"
          items={[{ label: 'Look for ready jobs now', icon: RefreshCw, testId: 'rescan-jobs', onSelect: () => void window.anubis.sessions.rescan() }]}
        />
      </SectionHeader>
      {/* Three equal buttons for what is made most often; the ⋯ menu keeps the rest. */}
      <div className="sv-actions" data-testid="sessions-actions">
        <button type="button" className="btn sv-btn" title={labelWithKey('New Claude session', 'newSession')} data-testid="open-new-session" onClick={() => useUi.getState().openDialog('new-session')}>
          <Plus size={14} aria-hidden /> Session
        </button>
        <button type="button" className="btn sv-btn" title="New tab" data-testid="new-tab" onClick={() => void newTabWithShell()}>
          <SquarePlus size={14} aria-hidden /> Tab
        </button>
        <button type="button" className="btn sv-btn" title={labelWithKey('New shell, split right', 'splitRight')} data-testid="new-shell" onClick={() => newShellWindow(undefined, 'right')}>
          <SquareTerminal size={14} aria-hidden /> Shell
        </button>
      </div>
      <WorkspaceItemsPanel />
      <SessionsTree />
    </>
  );
}
