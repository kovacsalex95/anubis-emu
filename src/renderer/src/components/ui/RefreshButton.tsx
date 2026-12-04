import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

export const MIN_SPIN_MS = 400;
const FLASH_MS = 1200;

/** True while `loading`, and for at least `MIN_SPIN_MS` after it started (so a fast load is still seen). */
export function useMinSpin(loading: boolean): boolean {
  const [spin, setSpin] = useState(loading);
  const started = useRef(0);
  useEffect(() => {
    if (loading) {
      started.current = Date.now();
      setSpin(true);
      return;
    }
    const left = started.current + MIN_SPIN_MS - Date.now();
    if (left <= 0) return setSpin(false);
    const t = setTimeout(() => setSpin(false), left);
    return () => clearTimeout(t);
  }, [loading]);
  return spin;
}

/**
 * One refresh icon button per view header. The icon spins while loading (at least 400 ms), "updated
 * hh:mm" flashes when new data lands, and an error shows a red dot with the message in the tooltip.
 */
export function RefreshButton(props: { label: string; loading: boolean; at: number | null; error: string | null; onClick: () => void; testId: string }) {
  const { label, loading, at, error, onClick, testId } = props;
  const spin = useMinSpin(loading);
  const [flash, setFlash] = useState(false);
  const prev = useRef(at);
  useEffect(() => {
    if (at === prev.current) return;
    const first = prev.current === null;
    prev.current = at;
    if (first || at === null) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), FLASH_MS);
    return () => clearTimeout(t);
  }, [at]);
  const time = at ? new Date(at).toTimeString().slice(0, 5) : null;
  return (
    <span className="refresh">
      {time && (
        <span className={flash ? 'sh-note flash' : 'sh-note'} data-testid={`${testId}-at`} data-flash={flash || undefined}>
          updated {time}
        </span>
      )}
      <button
        type="button"
        className="ib ib-sm refresh-btn"
        aria-label={label}
        title={error ? `${label} (last error: ${error})` : label}
        onClick={onClick}
        disabled={spin}
        data-testid={testId}
        data-spinning={spin || undefined}
      >
        <RefreshCw size={14} className={spin ? 'spin' : undefined} aria-hidden />
        {error && <span className="err-dot" data-testid={`${testId}-error`} />}
      </button>
    </span>
  );
}
