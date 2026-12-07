import { useEffect, useRef } from 'react';
import { DockviewReact, themeAbyss, type DockviewApi, type DockviewReadyEvent, type IWatermarkPanelProps } from 'dockview-react';
import { useShallow } from 'zustand/react/shallow';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { TerminalPanel } from './TerminalPanel';
import { PaneHeader } from './PaneHeader';
import { ProjectTabCard } from './ProjectTabCard';
import { focus, setVisible } from '../terminals';
import { newShellWindow } from '../actions';
import { dockApis as apis, takePendingPlacement } from '../dock';
import { placement } from '../../../shared/placement';

const components = { terminal: TerminalPanel };

export function revealWindow(winId: string): void {
  const st = useAnubis.getState();
  const win = st.windows.find((w) => w.id === winId);
  if (!win) return;
  st.setActiveTab(win.tabId);
  apis.get(win.tabId)?.getPanel(winId)?.api.setActive();
  st.setActiveWin(winId);
  // The tab may only become visible on the next frame; focus the terminal then, unless a double-click on the row
  // has meanwhile opened the name-and-colour editor, which keeps the focus.
  requestAnimationFrame(() => {
    if (!useUi.getState().editTarget) focus(winId);
  });
}

function Watermark(_props: IWatermarkPanelProps) {
  const tabId = useAnubis((s) => s.activeTabId);
  // A project's tab (made by a workspace for its orchestrator) shows the project's main button instead.
  const projectKey = useAnubis((s) => s.tabs.find((t) => t.id === s.activeTabId)?.projectKey);
  if (tabId && projectKey) return <ProjectTabCard tabId={tabId} />;
  return (
    <div className="watermark">
      <p>No windows in this tab.</p>
      <button className="btn" onClick={() => tabId && newShellWindow(tabId)}>
        New shell
      </button>
    </div>
  );
}

/** One dockview per tab: its windows, splits and their layout (saved as JSON in the tab). */
export function TabView({ tabId, visible }: { tabId: string; visible: boolean }) {
  const apiRef = useRef<DockviewApi | null>(null);
  const winIds = useAnubis(useShallow((s) => s.windows.filter((w) => w.tabId === tabId).map((w) => w.id)));

  const sync = (api: DockviewApi, ids: string[]) => {
    const want = new Set(ids);
    for (const panel of [...api.panels]) {
      if (!want.has(panel.id)) api.removePanel(panel);
    }
    for (const id of ids) {
      if (api.getPanel(id)) continue;
      const want = takePendingPlacement(id);
      const position = placement({
        direction: want?.direction ?? 'right',
        focused: want ? want.focused : useAnubis.getState().activeWinId,
        dockActive: api.activePanel?.id,
        panels: api.panels.map((p) => p.id),
      });
      api.addPanel({ id, component: 'terminal', title: id, renderer: 'always', ...(position ? { position } : {}) });
    }
  };

  const onReady = (event: DockviewReadyEvent) => {
    const api = event.api;
    apiRef.current = api;
    apis.set(tabId, api);
    const st = useAnubis.getState();
    const tab = st.tabs.find((t) => t.id === tabId);
    const ids = st.windows.filter((w) => w.tabId === tabId).map((w) => w.id);
    if (tab?.layout) {
      try {
        api.fromJSON(tab.layout as Parameters<DockviewApi['fromJSON']>[0]);
      } catch {
        api.clear();
      }
    }
    sync(api, ids);
    api.onDidLayoutChange(() => {
      useAnubis.getState().setLayout(tabId, api.toJSON());
    });
  };

  useEffect(() => {
    if (apiRef.current) sync(apiRef.current, winIds);
  }, [winIds]);
  useEffect(() => () => void apis.delete(tabId), [tabId]);
  // WebGL only for the shown tab's terminals (terminals.ts setVisible).
  useEffect(() => {
    for (const id of winIds) setVisible(id, visible);
  }, [visible, winIds]);

  return (
    <div className={visible ? 'tab-view' : 'tab-view hidden'} data-testid="tab-view" data-tab-id={tabId}>
      <DockviewReact
        components={components}
        defaultTabComponent={PaneHeader}
        watermarkComponent={Watermark}
        onReady={onReady}
        theme={themeAbyss}
        disableFloatingGroups
        singleTabMode="fullwidth"
      />
    </div>
  );
}
