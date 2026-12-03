import { useEffect, useState } from 'react';
import type { WinStatus, WinStatusInfo } from '../../../../shared/status';

const LABEL: Record<WinStatus, string> = {
  shell: 'shell',
  starting: 'starting',
  busy: 'busy',
  idle: 'idle',
  'needs-you': 'needs you',
  exited: 'exited',
  unknown: 'status unknown',
};

export function statusLabel(status: WinStatus): string {
  return LABEL[status] ?? status;
}

/** "12s", "4m", "2h 5m": the short form the tree shows ("idle 4m"). */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** "idle 4m", "needs you", "busy 12m"; empty for a shell. */
export function statusText(info: WinStatusInfo | undefined, now: number): string {
  const status = info?.status ?? 'shell';
  if (status === 'shell') return '';
  const timed = status === 'idle' || status === 'busy' || status === 'exited';
  return timed && info ? `${statusLabel(status)} ${ago(now - info.since)}` : statusLabel(status);
}

/** The current time, re-read every 15 s, so status times stay current. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export type StatusDotProps = {
  status: WinStatus | 'ghost';
  /** The tooltip; defaults to the status label. */
  title?: string;
  testId?: string;
};

/**
 * The 8 px status dot: busy pulses, needs-you is red with a soft ring, exited is hollow, `ghost`
 * (a ready job) is dashed. `data-status` carries the value for tests.
 */
export function StatusDot({ status, title, testId = 'status-dot' }: StatusDotProps) {
  const label = status === 'ghost' ? 'ready to launch' : statusLabel(status);
  return <span className={`sd sd-${status}`} title={title ?? label} role="img" aria-label={label} data-testid={testId} data-status={status} />;
}
