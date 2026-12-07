import { Plus, RefreshCw, SquarePlus, SquareTerminal } from 'lucide-react';
import { useUi } from '../ui';
import { newShellPane, newTabWithPicker } from '../actions';
import { Menu, SectionHeader } from '../components/ui';
import { SessionsTree } from './sessions/SessionsTree';
import { startReadyJobs } from './sessions/jobs';
import { keyLabel, labelWithKey } from '../platform';

// App-level: the ready jobs feed the status bar and the Projects badge whichever view is open.
startReadyJobs();

/**
 * The Sessions view: the header, then the tree of the shown workspace's tabs and shells. Its projects, folders and
 * Jira issues are edited from the workspace's menu (and the empty workspace); New Claude session is in the ⋯ menu,
 * the palette and its shortcut.
 */
export function SessionsView() {
  return (
    <>
      <SectionHeader title="Sessions">
        <Menu
          label="More"
          testId="sessions-more"
          items={[
            { label: 'New Claude session…', icon: Plus, hint: keyLabel('newSession'), testId: 'more-new-session', onSelect: () => useUi.getState().openDialog('new-session') },
            { label: 'Look for ready jobs now', icon: RefreshCw, testId: 'rescan-jobs', onSelect: () => void window.anubis.sessions.rescan() },
          ]}
        />
      </SectionHeader>
      {/* Two equal buttons for what is made most often; the ⋯ menu keeps the rest. */}
      <div className="sv-actions" data-testid="sessions-actions">
        <button type="button" className="btn sv-btn" title="New tab" data-testid="new-tab" onClick={() => void newTabWithPicker()}>
          <SquarePlus size={14} aria-hidden /> Tab
        </button>
        <button type="button" className="btn sv-btn" title={labelWithKey('New shell, split right', 'splitRight')} data-testid="new-shell" onClick={() => void newShellPane(undefined, 'right')}>
          <SquareTerminal size={14} aria-hidden /> Shell
        </button>
      </div>
      <SessionsTree />
    </>
  );
}
