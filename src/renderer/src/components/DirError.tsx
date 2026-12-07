import { useState } from 'react';
import { addRootAndRetry, addRootTitle } from '../folders';

/** A refused folder, as a section shows it: main's reason, and, when no work folder holds it, the way out. */
export type DirProblem = { error: string; outside?: string };

/**
 * The error line right under the input that caused it. When the folder is only outside every work folder,
 * "Add as a work folder and continue" adds it and retries the refused action (`retry`: null when done, else why not).
 */
export function DirError({ problem, retry, onDone, testId }: { problem: DirProblem | null; retry: () => Promise<string | null>; onDone: (error: string | null) => void; testId: string }) {
  const [busy, setBusy] = useState(false);
  if (!problem) return null;
  const outside = problem.outside;
  return (
    <div className="dir-error" data-testid={testId}>
      <p className="error" role="alert">
        {problem.error}
      </p>
      {outside && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          title={addRootTitle(outside)}
          data-testid={`${testId}-add-root`}
          onClick={() => {
            setBusy(true);
            void addRootAndRetry(outside, retry).then((err) => {
              setBusy(false);
              onDone(err);
            });
          }}
        >
          {busy ? 'Adding…' : 'Add as a work folder and continue'}
        </button>
      )}
    </div>
  );
}
