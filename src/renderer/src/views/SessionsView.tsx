import { Plus, RefreshCw, SquarePlus, SquareTerminal } from 'lucide-react';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { newShellWindow } from '../actions';
import { IconButton, Menu, SectionHeader } from '../components/ui';
import { SessionsTree } from './sessions/SessionsTree';
import { startReadyJobs } from './sessions/jobs';
import { keyLabel, labelWithKey } from '../platform';

// App-level: the ready jobs feed the status bar and the Projects badge whichever view is open.
startReadyJobs();

/** The Sessions view: the header, then the tree. */
export function SessionsView() {
  return (
    <>
      <SectionHeader title="Sessions">
        <IconButton
          icon={Plus}
          variant="primary"
          label={labelWithKey('New Claude session', 'newSession')}
          testId="open-new-session"
          onClick={() => useUi.getState().openDialog('new-session')}
        />
        <Menu
          label="More"
          testId="sessions-more"
          items={[
            { label: 'New tab', icon: SquarePlus, testId: 'new-tab', onSelect: () => useAnubis.getState().addTab() },
            { label: 'New shell', icon: SquareTerminal, hint: keyLabel('splitRight'), testId: 'new-shell', onSelect: () => newShellWindow(undefined, 'right') },
            { label: 'Look for ready jobs now', icon: RefreshCw, testId: 'rescan-jobs', onSelect: () => void window.anubis.sessions.rescan() },
          ]}
        />
      </SectionHeader>
      <SessionsTree />
    </>
  );
}
