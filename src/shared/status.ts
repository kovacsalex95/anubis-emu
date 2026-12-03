export const STATUSES = ['shell', 'starting', 'busy', 'idle', 'needs-you', 'exited', 'unknown'] as const;
export type WinStatus = (typeof STATUSES)[number];

export type WinStatusInfo = {
  status: WinStatus;
  /** When the window entered this status (ms since epoch). */
  since: number;
  /** Set when hook events are unavailable: needs-you cannot be detected. */
  needsYouOff?: boolean;
};

export type StatusMap = Record<string, WinStatusInfo>;
