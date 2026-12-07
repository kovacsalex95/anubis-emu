import { recheckNames, refreshWindowName } from './autoNames';
import { readLiveFolders } from './liveFolders';
import { useAnubis } from './store';

/**
 * The pane headers' folders follow `cd` (decisions.md "New shells open in the live folder"): every 2 s, while the
 * app is visible, one call reads the folders of every window of the shown tab; a pane that gets focus and a tab
 * that is shown are read at once. Hidden tabs are not read: their headers catch up when shown. The automatic names
 * read the same results (`recheckNames`), with a full re-check every third tick.
 */

const POLL_MS = 2000;
const FULL_EVERY = 3;

/** Starts the poll; returns the function that stops it. */
export function startPanePoll(): () => void {
  let tick = 0;
  let busy = false;
  const poll = async () => {
    if (busy || document.visibilityState !== 'visible') return;
    const st = useAnubis.getState();
    const tabId = st.activeTabId;
    if (!tabId) return;
    const wins = st.windows.filter((w) => w.tabId === tabId);
    if (wins.length === 0) return;
    busy = true;
    try {
      const before = new Map(wins.map((w) => [w.id, w.cwd]));
      const folders = await readLiveFolders(wins.map((w) => w.id));
      tick += 1;
      recheckNames(tabId, folders, before, tick % FULL_EVERY === 0);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void poll(), POLL_MS);
  const unsubscribe = useAnubis.subscribe((s, prev) => {
    if (s.activeTabId !== prev.activeTabId) void poll();
    // A pane got focus: its folder (and automatic name) now.
    const id = s.activeWinId;
    if (id && id !== prev.activeWinId) void readLiveFolders([id]).then((f) => f[id] && refreshWindowName(id, f[id]));
  });
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
