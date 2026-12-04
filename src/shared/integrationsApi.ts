/** The app's Claude Code hook (Settings → Integrations). */

export type DiffLine = { op: ' ' | '+' | '-'; text: string };

export type HookStatus = {
  /** Shell paths (where Claude Code runs). */
  settingsPath: string;
  handlerPath: string;
  eventsDir: string;
  /** Events (of SessionStart, Stop, Notification, SessionEnd) that have the app's entry. */
  installed: string[];
  handlerCurrent: boolean;
  /** Events that still run META's own `scripts/events.py` (both may run side by side). */
  metaEvents: string[];
  settingsError: string | null;
  /** `python3 --version`, or null when python3 is missing (the status then falls back to busy/idle only). */
  python: string | null;
};

/** `replace`: install, and take out META's own `scripts/events.py` entries. */
export type HookKind = 'install' | 'remove' | 'replace';

export type HookPreview =
  | { ok: true; kind: HookKind; settingsPath: string; baseHash: string; changed: boolean; diff: DiffLine[]; metaEvents: string[] }
  | { ok: false; error: string };

export type HookApplyResult = { ok: true; backup: string | null } | { ok: false; error: string };

export interface IntegrationsApi {
  hookStatus(): Promise<HookStatus>;
  /** The exact `~/.claude/settings.json` change, for consent. Nothing is written. */
  hookPreview(kind: HookKind): Promise<HookPreview>;
  /** Applies the previewed change; refused when the file changed since the preview (`baseHash`). */
  hookApply(kind: HookKind, baseHash: string): Promise<HookApplyResult>;
}
