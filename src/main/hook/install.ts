import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import type { AppDirs } from '../host';
import { APP_DIR_NAME } from '../host/types';
import { hfs } from '../host/fs';
import { eventsDirOf } from '../status/events';

/**
 * The app's Claude Code hook. The app copies its handler into its data folder (`<data>/hooks/anubis-events.py`, see
 * Host.appDirs) and adds one entry per event to `~/.claude/settings.json` where Claude Code runs (on Windows: inside
 * WSL), only after the user has seen the exact diff and said yes. Every other hook is kept as it is. All paths here
 * are shell paths.
 */

export const HOOK_EVENTS = ['SessionStart', 'Stop', 'Notification', 'SessionEnd'] as const;
export const HANDLER_NAME = 'anubis-events.py';
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * What marks an entry as the app's: a Python handler in the app's own hooks folder (`…/<app dir>/hooks/<file>.py`).
 * Any file name counts, so a handler an older build installed under another name is recognised and replaced.
 */
const OWN_RE = new RegExp(`/${escRe(APP_DIR_NAME)}/hooks/[^/'"\\s]+\\.py(['"]|\\s|$)`);
/** An orchestrator's own handler (META's `…/scripts/events.py`), which the app's hook can take over. */
const META_RE = /(^|[\s'"/])scripts\/events\.py['"]?\s*$/;

export type HookPaths = { settings: string; backup: string; handler: string; eventsDir: string };

/** `home` and `dirs` are the Host's (the shells' world). */
export function hookPaths(home: string, dirs: AppDirs): HookPaths {
  const settings = posix.join(home, '.claude', 'settings.json');
  return {
    settings,
    backup: `${settings}.anubis-bak`,
    handler: posix.join(dirs.data, 'hooks', HANDLER_NAME),
    eventsDir: eventsDirOf(dirs.state),
  };
}

/** `'…'` for sh, which Claude Code runs hook commands with. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The events folder goes in as an argument, so the handler needs no platform logic of its own. */
export function hookCommand(handler: string, eventsDir: string): string {
  return `python3 ${shQuote(handler)} ${shQuote(eventsDir)}`;
}

type Json = Record<string, unknown>;
type HookEntry = { type?: unknown; command?: unknown; timeout?: unknown };
type Group = { matcher?: unknown; hooks?: unknown };

function isObj(v: unknown): v is Json {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function commandsOf(group: unknown): string[] {
  if (!isObj(group) || !Array.isArray(group.hooks)) return [];
  return (group.hooks as HookEntry[]).map((h) => (isObj(h) && typeof h.command === 'string' ? h.command : ''));
}

const isOwn = (cmd: string): boolean => OWN_RE.test(cmd);
const isMeta = (cmd: string): boolean => META_RE.test(cmd) && !isOwn(cmd);

export type HookState = {
  /** Events that have the app's entry. */
  installed: string[];
  /** Events that still run META's own `scripts/events.py`. */
  metaEvents: string[];
};

export function readHookState(settings: Json): HookState {
  const hooks = isObj(settings.hooks) ? settings.hooks : {};
  const installed: string[] = [];
  const metaEvents: string[] = [];
  for (const ev of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[ev]) ? (hooks[ev] as unknown[]) : [];
    const cmds = groups.flatMap(commandsOf);
    if (cmds.some(isOwn)) installed.push(ev);
    if (cmds.some(isMeta)) metaEvents.push(ev);
  }
  return { installed, metaEvents };
}

/** Removes matching hook entries; drops groups and event arrays that it emptied (never ones that were empty). */
function removeEntries(settings: Json, match: (cmd: string) => boolean): void {
  if (!isObj(settings.hooks)) return;
  const hooks = settings.hooks;
  for (const ev of Object.keys(hooks)) {
    const groups = hooks[ev];
    if (!Array.isArray(groups)) continue;
    let touched = false;
    const kept: unknown[] = [];
    for (const g of groups as Group[]) {
      if (!isObj(g) || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const hs = (g.hooks as HookEntry[]).filter((h) => !(isObj(h) && typeof h.command === 'string' && match(h.command)));
      if (hs.length === g.hooks.length) kept.push(g);
      else {
        touched = true;
        if (hs.length > 0) kept.push({ ...g, hooks: hs });
      }
    }
    if (!touched) continue;
    if (kept.length > 0) hooks[ev] = kept;
    else delete hooks[ev];
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;
}

export type PlanKind = 'install' | 'remove';
export type PlanOptions = { replaceMeta?: boolean };

/**
 * The settings after the change (pure). Install: one `{hooks:[{type,command,timeout:2}]}` group per event that lacks
 * the app's entry, appended after the others; an older entry of the app's with another path is replaced. With
 * `replaceMeta`, META's `scripts/events.py` entries are removed too.
 */
export function planSettings(settings: Json, kind: PlanKind, cmd: string, opts: PlanOptions = {}): Json {
  const next = structuredClone(settings);
  if (kind === 'remove') {
    removeEntries(next, isOwn);
    return next;
  }
  removeEntries(next, (c) => isOwn(c) && c !== cmd);
  if (opts.replaceMeta) removeEntries(next, isMeta);
  const hooks: Json = isObj(next.hooks) ? next.hooks : {};
  for (const ev of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[ev]) ? (hooks[ev] as unknown[]) : [];
    if (groups.flatMap(commandsOf).includes(cmd)) continue;
    hooks[ev] = [...groups, { hooks: [{ type: 'command', command: cmd, timeout: 2 }] }];
  }
  next.hooks = hooks;
  return next;
}

/** The indent of a JSON file's first indented line (2 when none). */
export function detectIndent(text: string): string | number {
  const m = /\n([ \t]+)\S/.exec(text);
  return m ? m[1]! : 2;
}

export type DiffLine = { op: ' ' | '+' | '-'; text: string };

/** A plain line diff (LCS). Files here are small (hundreds of lines). */
export function lineDiff(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i]! });
      i++;
      j++;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ op: '-', text: a[i++]! });
    else out.push({ op: '+', text: b[j++]! });
  }
  while (i < n) out.push({ op: '-', text: a[i++]! });
  while (j < m) out.push({ op: '+', text: b[j++]! });
  return out;
}

/** Keeps `context` unchanged lines around each change; a gap becomes one `…` line. */
export function compactDiff(d: DiffLine[], context = 3): DiffLine[] {
  const keep = d.map(() => false);
  d.forEach((l, k) => {
    if (l.op !== ' ') for (let x = Math.max(0, k - context); x <= Math.min(d.length - 1, k + context); x++) keep[x] = true;
  });
  const out: DiffLine[] = [];
  let gap = false;
  d.forEach((l, k) => {
    if (keep[k]) {
      out.push(l);
      gap = false;
    } else if (!gap) {
      out.push({ op: ' ', text: '…' });
      gap = true;
    }
  });
  return out;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export type HookPreview = {
  ok: true;
  kind: PlanKind;
  settingsPath: string;
  /** The current file's hash: install/remove refuse when the file changed since this preview. */
  baseHash: string;
  changed: boolean;
  diff: DiffLine[];
  metaEvents: string[];
};

export function readSettingsText(file: string): string | null {
  return hfs.readTextOrNull(file);
}

/** The preview the dialog shows: the exact diff. */
export function previewChange(home: string, dirs: AppDirs, kind: PlanKind, opts: PlanOptions = {}): HookPreview | { ok: false; error: string } {
  const p = hookPaths(home, dirs);
  const before = readSettingsText(p.settings);
  let json: unknown = {};
  if (before !== null && before.trim() !== '') {
    try {
      json = JSON.parse(before);
    } catch {
      return { ok: false, error: `${p.settings} is not valid JSON; fix it first (nothing was changed)` };
    }
  }
  if (!isObj(json)) return { ok: false, error: `${p.settings} is not a JSON object (nothing was changed)` };
  const indent = before ? detectIndent(before) : 2;
  const nextObj = planSettings(json, kind, hookCommand(p.handler, p.eventsDir), opts);
  const after = JSON.stringify(nextObj, null, indent) + '\n';
  const beforeText = before ?? '';
  const changed = JSON.stringify(nextObj) !== JSON.stringify(json);
  return {
    ok: true,
    kind,
    settingsPath: p.settings,
    baseHash: sha256(beforeText),
    changed,
    diff: compactDiff(lineDiff(beforeText === '' ? [] : beforeText.replace(/\n$/, '').split('\n'), after.replace(/\n$/, '').split('\n'))),
    metaEvents: readHookState(json).metaEvents,
  };
}

export type ApplyResult = { ok: true; backup: string | null } | { ok: false; error: string };

/**
 * Applies a previewed change. Refuses when the settings file changed since the preview. Copies the handler first
 * (install), then keeps a backup of the old file, then writes atomically with the old file's mode.
 */
/** `handlerSource`: the handler shipped with the app, a path on this machine (not a shell path). */
export function applyChange(home: string, dirs: AppDirs, kind: PlanKind, baseHash: string, handlerSource: string, opts: PlanOptions = {}): ApplyResult {
  const p = hookPaths(home, dirs);
  const before = readSettingsText(p.settings);
  if (sha256(before ?? '') !== baseHash) return { ok: false, error: 'settings.json changed since the preview; review the change again' };
  const prev = previewChange(home, dirs, kind, opts);
  if (!prev.ok) return prev;
  if (kind === 'install') {
    hfs.mkdirp(posix.dirname(p.handler));
    hfs.copyIn(handlerSource, p.handler);
    hfs.chmod(p.handler, 0o755);
    hfs.mkdirp(p.eventsDir);
  }
  if (!prev.changed) return { ok: true, backup: null };
  let mode = 0o600;
  let backup: string | null = null;
  if (before !== null) {
    mode = (hfs.stat(p.settings)?.mode ?? 0o600) & 0o777;
    hfs.copy(p.settings, p.backup);
    hfs.chmod(p.backup, 0o600);
    backup = p.backup;
  } else {
    hfs.mkdirp(posix.dirname(p.settings));
  }
  const json = before && before.trim() !== '' ? (JSON.parse(before) as Json) : {};
  const after = JSON.stringify(planSettings(json, kind, hookCommand(p.handler, p.eventsDir), opts), null, before ? detectIndent(before) : 2) + '\n';
  hfs.writeAtomic(p.settings, after, mode);
  return { ok: true, backup };
}

export type HookStatus = {
  settingsPath: string;
  handlerPath: string;
  eventsDir: string;
  /** Events with the app's entry. All four = installed. */
  installed: string[];
  /** The installed handler is the same file as the app's. */
  handlerCurrent: boolean;
  metaEvents: string[];
  /** settings.json could not be read as JSON. */
  settingsError: string | null;
};

export function hookStatus(home: string, dirs: AppDirs, handlerSource: string): HookStatus {
  const p = hookPaths(home, dirs);
  let state: HookState = { installed: [], metaEvents: [] };
  let settingsError: string | null = null;
  const text = readSettingsText(p.settings);
  if (text !== null && text.trim() !== '') {
    try {
      const j: unknown = JSON.parse(text);
      if (isObj(j)) state = readHookState(j);
      else settingsError = 'not a JSON object';
    } catch {
      settingsError = 'not valid JSON';
    }
  }
  let handlerCurrent = false;
  try {
    handlerCurrent = hfs.readText(p.handler) === readFileSync(handlerSource, 'utf8');
  } catch {
    // missing
  }
  return { settingsPath: p.settings, handlerPath: p.handler, eventsDir: p.eventsDir, ...state, handlerCurrent, settingsError };
}
