import { create } from 'zustand';
import type { LaunchCard, MetaView } from '../../shared/meta';
import type { LaunchResult } from '../../shared/api';
import { launchInNewWindow, launchInWindow } from './launch';
import { useAnubis } from './store';
import { revealWindow } from './components/TabView';
import { tabForProjectKey as tabFor } from './tabs';

const REFRESH_MS = 60_000;

/**
 * The latest META snapshot, shared by the Projects view, the Jira view's badges and the status bar.
 * Loaded at app level (`startMetaPolling`), whichever view is shown.
 */
export const useMetaView = create<{ view: MetaView | null; loading: boolean; set(v: MetaView): void; load(force: boolean): Promise<void> }>(
  (set) => ({
    view: null,
    loading: false,
    set: (view) => set({ view }),
    async load(force) {
      set({ loading: true });
      try {
        set({ view: await window.anubis.meta.snapshot(force) });
      } catch (err) {
        console.error('meta snapshot failed', err);
      } finally {
        set({ loading: false });
      }
    },
  }),
);

/** Loads now and every minute. Returns the stop function. */
export function startMetaPolling(): () => void {
  const load = useMetaView.getState().load;
  void load(false);
  const t = setInterval(() => void load(false), REFRESH_MS);
  return () => clearInterval(t);
}


/** Opens a window in the project's tab and has main type the card's launch line (main re-reads the file). */
export function launchCard(card: LaunchCard): Promise<LaunchResult> {
  return launchInNewWindow(tabFor(card.key, card.name), { cwd: card.cwd, name: card.name }, card.key, (winId) =>
    window.anubis.meta.launchCard(winId, card.file),
  );
}

/**
 * Returns a line to show beside the button. With no running META session, it
 * types `claude -n META` into a META window (Enter stays the user's), and asks for a second click.
 */
export async function startViaMeta(key: string, label: string | null = null): Promise<string> {
  const res = await window.anubis.meta.start(key, label);
  const line = label ? `/start ${key} ${label}` : `/start ${key}`;
  if (res.ok) {
    revealWindow(res.winId);
    return `${line} typed in META: press Enter there.`;
  }
  if (!('needLaunch' in res)) {
    if (res.winId) revealWindow(res.winId);
    return res.error;
  }
  const mode = useAnubis.getState().settings?.defaultPermissionMode;
  const spec = { ...res.spec, ...(mode ? { permissionMode: mode } : {}) };
  const launched = res.winId
    ? (revealWindow(res.winId), await launchInWindow(res.winId, spec))
    : await launchInNewWindow(tabFor('META'), spec);
  if (!launched.ok) return `META could not be started: ${launched.error}`;
  return `META is not running: its launch line is typed. Press Enter there; ${line} is typed into META once it is ready (Enter stays yours).`;
}
