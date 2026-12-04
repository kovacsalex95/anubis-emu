import { create } from 'zustand';
import type { ActionInput, ActionName, PageActionResult, PlannerState, ProviderInfo } from '../../shared/provider';
import type { LaunchResult } from '../../shared/api';
import { launchInNewWindow } from './launch';
import { useAnubis } from './store';
import { useMetaView } from './meta';
import { useUi } from './ui';
import { revealWindow } from './components/TabView';

/** The trusted providers and the planner's queue, as the page knows them. */
export const useProviders = create<{ list: ProviderInfo[]; planner: PlannerState | null; load(): Promise<void> }>((set) => ({
  list: [],
  planner: null,
  async load() {
    set({ list: await window.anubis.providers.list() });
  },
}));

/** Subscribes to main's pushes; returns the stop function. */
export function startProviders(): () => void {
  void useProviders.getState().load();
  const off1 = window.anubis.providers.onChanged((list) => {
    useProviders.setState({ list });
    void window.anubis.settings.get().then((s) => useAnubis.getState().setSettings(s));
    void useMetaView.getState().load(true);
  });
  const off2 = window.anubis.providers.onPlanner((planner) => useProviders.setState({ planner }));
  return () => {
    off1();
    off2();
  };
}

export type ProjectsMode = 'provider' | 'meta' | 'builtin';

/** The active provider wins; then a META folder set in Settings; else the built-in list. */
export function projectsMode(s: { activeProvider?: string; metaRoot?: string } | null | undefined): ProjectsMode {
  if (s?.activeProvider) return 'provider';
  if (s?.metaRoot) return 'meta';
  return 'builtin';
}

export function useProjectsMode(): ProjectsMode {
  return useAnubis((s) => projectsMode(s.settings));
}

/** The tab for a project key (created if missing). */
function tabFor(key: string): string {
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.projectKey === key) ?? st.tabs.find((t) => t.title === key);
  return tab ? tab.id : st.addTab(key, undefined, key);
}

/**
 * A Planner tab (the provider's name, its own colour, collapsed in the tree) with a window in the
 * planner folder; main types `claude -n "<sessionName>"` there and submits it.
 */
export async function openPlanner(): Promise<LaunchResult> {
  const spec = await window.anubis.providers.plannerSpec();
  if (!spec.ok) return spec;
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.title === spec.providerName && !t.projectKey);
  const tabId = tab?.id ?? st.addTab(spec.providerName, 'purple');
  if (!tab) st.setTabCollapsed(tabId, true);
  return launchInNewWindow(tabId, { cwd: spec.cwd, name: spec.name }, undefined, (winId) => window.anubis.providers.launchPlanner(winId));
}

/** Runs a provider action and turns its result into the line shown beside the button (or null). */
export async function runProviderAction(input: ActionInput): Promise<string | null> {
  let res: PageActionResult;
  try {
    res = await window.anubis.providers.action(input);
  } catch {
    return 'provider error (see the log)';
  }
  return handleResult(res, input.key);
}

async function handleResult(res: PageActionResult, key: string | undefined): Promise<string | null> {
  if (!res.ok) return res.error;
  switch (res.kind) {
    case 'done':
      void useMetaView.getState().load(true);
      return res.message || null;
    case 'type': {
      if (res.planner === 'typed' && res.winId) revealWindow(res.winId);
      if (res.planner === 'open') {
        const opened = await openPlanner();
        if (!opened.ok) return `${res.providerName}'s planner could not be started: ${opened.error}`;
        return `${res.providerName} is starting; ${res.line} is sent once it is ready.`;
      }
      return res.planner === 'typed' ? `${res.line} sent to ${res.providerName}.` : `${res.line} queued for ${res.providerName}.`;
    }
    case 'launch': {
      const card = res.card;
      const l = await launchInNewWindow(tabFor(card.key), { cwd: card.cwd, name: card.name }, card.key, (winId) => window.anubis.providers.launchFile(winId, card.file));
      return l.ok ? null : l.error;
    }
    case 'list': {
      if (res.items.length === 0) return 'Nothing to pick.';
      return new Promise((resolve) => {
        useUi.getState().ask({
          title: key ? `Pick for ${key}` : 'Pick one',
          body: res.items.map((i) => `${i.key ? `${i.key} ` : ''}${i.title}${i.reason ? ` (${i.reason})` : ''}`),
          actions: res.items.slice(0, 8).map((i) => ({
            label: `${i.action} ${i.key ?? ''}`.trim(),
            run: () => void runProviderAction({ action: i.action, ...(i.key ? { key: i.key } : {}) }).then(resolve),
          })),
        });
      });
    }
  }
}

/** The view's action ids → the protocol's action names. */
export const ACTION_OF: Readonly<Record<string, ActionName>> = {
  start: 'start',
  continue: 'continue',
  done: 'done',
  parked: 'park',
  archived: 'archive',
};
