export const STATUSES = ['shell', 'starting', 'busy', 'idle', 'needs-you', 'exited', 'unknown'] as const;
export type WinStatus = (typeof STATUSES)[number];

export type WinStatusInfo = {
  status: WinStatus;
  /** When the window entered this status (ms since epoch). */
  since: number;
  /** Set when hook events are unavailable: needs-you cannot be detected. */
  needsYouOff?: boolean;
  /**
   * A shell with no Claude running whose terminal belongs to another program (vim, a build): a launch would not reach
   * its prompt, so the pane's Claude buttons are disabled. Left out when it is at its prompt or nobody can tell.
   */
  foreground?: true;
};

export type StatusMap = Record<string, WinStatusInfo>;
