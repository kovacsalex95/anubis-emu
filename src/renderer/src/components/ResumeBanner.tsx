import { useState } from 'react';
import { resumableCount, resumeEverything } from '../commands';
import { useAnubis } from '../store';
import { useUi } from '../ui';

/**
 * After a start, when Claude sessions that ran here can be resumed: one line offering to resume them all. Nothing
 * resumes on its own; the line types `claude --resume …` into each window (Enter stays the user's unless Settings
 * says otherwise). Shown until dismissed or used, or until no window is resumable.
 */
export function ResumeBanner() {
  const done = useUi((s) => s.resumeBannerDone);
  // The selector runs on every store change (statuses, windows, exited shells), so the count stays current.
  const count = useAnubis((s) => (s.loaded ? resumableCount() : 0));
  const [busy, setBusy] = useState(false);
  if (done || count === 0) return null;
  return (
    <div className="banner" role="status" data-testid="resume-banner">
      <span className="grow">
        {count === 1 ? '1 Claude session was running here before.' : `${count} Claude sessions were running here before.`} Each can be resumed.
      </span>
      <button
        type="button"
        className="btn primary"
        disabled={busy}
        data-testid="resume-all"
        onClick={async () => {
          setBusy(true);
          await resumeEverything();
          setBusy(false);
          useUi.getState().dismissResumeBanner();
        }}
      >
        Resume all
      </button>
      <button type="button" className="btn" onClick={() => useUi.getState().dismissResumeBanner()} data-testid="resume-dismiss">
        Dismiss
      </button>
    </div>
  );
}
