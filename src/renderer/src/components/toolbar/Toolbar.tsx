import { useMemo, useState } from 'react';
import { useProjectsMode } from '../../providers';
import { Activity, ListChecks } from 'lucide-react';
import { buildTree } from '../../../../shared/sessionsTree';
import { nextFromMeta, nextItems, type NextItem } from '../../../../shared/projects';
import { runningCount, runningRows, type RunningRow } from '../../../../shared/toolbarModel';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { useMetaView } from '../../meta';
import { useJira } from '../../jira';
import { startBuiltin, useProjects } from '../../projects';
import { canResume, resumeWindow } from '../../resume';
import { revealWindow } from '../TabView';
import { closedSet } from '../../views/sessions/jobs';
import { typeMetaCommand } from '../../views/projects/metaCommand';
import { StatusDot, statusText, useNow } from '../ui';
import { Popover, useListKeys } from './Popover';

/**
 * The 32 px strip at the top of the main area. Left: the active tab's title and key. Right: Next, Running
 * sessions (with a live count), and the busy / needs-you counts.
 */
export function Toolbar() {
  const tab = useAnubis((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null);
  const busy = useAnubis((s) => s.windows.filter((w) => s.statuses[w.id]?.status === 'busy').length);
  const needs = useAnubis((s) => s.windows.filter((w) => s.statuses[w.id]?.status === 'needs-you').length);
  const running = useAnubis((s) => runningCount(s.windows, (id) => s.statuses[id]?.status));
  return (
    <div className="toolbar" data-testid="toolbar">
      <span className="tb-title" data-testid="tb-title">
        {tab?.title ?? ''}
      </span>
      {tab?.projectKey && tab.projectKey !== tab.title && <span className="tb-key">{tab.projectKey}</span>}
      <span className="tb-grow" />
      <Popover label="Next" testId="tb-next" trigger={<><ListChecks size={14} aria-hidden /> Next</>} title="What to do next" width={440}>
        {(close) => <NextList close={close} />}
      </Popover>
      <Popover
        label="Running sessions"
        testId="tb-running"
        trigger={
          <>
            <Activity size={14} aria-hidden /> Running <span className="tb-count" data-testid="tb-running-count">{running}</span>
          </>
        }
        title="Running sessions"
      >
        {(close) => <RunningList close={close} />}
      </Popover>
      <span className="tb-stat" title="busy" data-testid="tb-busy">
        <StatusDot status="busy" testId="tb-dot" /> {busy}
      </span>
      <span className={needs ? 'tb-stat needs' : 'tb-stat'} title="needs you" data-testid="tb-needs">
        <StatusDot status="needs-you" testId="tb-dot" /> {needs}
      </span>
    </div>
  );
}

function useNextItems(): NextItem[] {
  const windows = useAnubis((s) => s.windows);
  const statuses = useAnubis((s) => s.statuses);
  const exited = useAnubis((s) => s.exited);
  const builtin = useProjectsMode() === 'builtin';
  const projects = useProjects((s) => s.list);
  const sprint = useJira((s) => s.sprint);
  const meta = useMetaView((s) => s.view);
  return useMemo(() => {
    if (!builtin) {
      if (!meta?.ok) return [];
      return nextFromMeta(meta.projects, (session) => (session ? (windows.find((w) => w.claude?.name === session)?.id ?? null) : null));
    }
    return nextItems({
      windows,
      statusOf: (id) => statuses[id]?.status,
      canResume: (w) => canResume(w, statuses[w.id], !!exited[w.id]),
      builtin: projects,
      jira: sprint?.ok ? sprint.issues.map((i) => ({ key: i.key, title: i.summary })) : [],
    });
  }, [builtin, meta, windows, statuses, exited, projects, sprint]);
}

export async function runNext(item: NextItem): Promise<string | null> {
  const a = item.act;
  switch (a.kind) {
    case 'focus':
      revealWindow(a.winId);
      return null;
    case 'resume': {
      revealWindow(a.winId);
      const res = await resumeWindow(a.winId);
      return res.ok ? null : res.error;
    }
    case 'start-builtin': {
      const p = useProjects.getState().list.find((x) => x.key === a.key);
      if (p) startBuiltin(p);
      return null;
    }
    case 'add-jira':
      useUi.getState().openProject({ originalKey: null, draft: { key: a.key, title: a.title, jiraKey: a.key } });
      return null;
    case 'meta-start':
      return typeMetaCommand('start', a.key);
  }
}

function NextList({ close }: { close: () => void }) {
  const items = useNextItems();
  const [note, setNote] = useState<string | null>(null);
  const pick = (i: number) => {
    const item = items[i];
    if (!item) return;
    void runNext(item).then((n) => (n ? setNote(n) : close()));
  };
  const nav = useListKeys(items.length, pick);
  return (
    <div className="tb-list" tabIndex={-1} ref={(el) => el?.focus()} onKeyDown={nav.onKeyDown} role="listbox" aria-label="Next" data-testid="next-list">
      {items.length === 0 && <p className="v-note">Nothing waiting. Add a project, or start a session.</p>}
      {items.map((it, i) => (
        <div
          key={it.id}
          role="option"
          aria-selected={i === nav.active}
          className={i === nav.active ? 'tb-item tb-next active' : 'tb-item tb-next'}
          title={it.reason}
          onMouseEnter={() => nav.setActive(i)}
          onClick={() => pick(i)}
          data-testid="next-item"
          data-kind={it.act.kind}
          data-key={it.key ?? undefined}
        >
          {/* Two lines: key and title, then the reason ("needs you" as its own label), both cut with an ellipsis. */}
          {it.key && <span className="tb-item-key">{it.key}</span>}
          <span className="tb-item-title">{it.title}</span>
          <span className="tb-item-why">
            {it.reason.startsWith('needs you') ? (
              <>
                <span className="tb-needs">needs you</span>
                {it.reason.slice('needs you'.length).replace(/^:\s*/, '')}
              </>
            ) : (
              it.reason
            )}
          </span>
        </div>
      ))}
      {note && <p className="v-note error">{note}</p>}
    </div>
  );
}

function RunningList({ close }: { close: () => void }) {
  const tabs = useAnubis((s) => s.tabs);
  const windows = useAnubis((s) => s.windows);
  const statuses = useAnubis((s) => s.statuses);
  const exited = useAnubis((s) => s.exited);
  const workspaces = useAnubis((s) => s.workspaces);
  const now = useNow();
  const [filter, setFilter] = useState('');
  // Global: every workspace's sessions; each tab row names its workspace.
  const rows = useMemo(() => {
    const tree = buildTree({ tabs, windows, closed: closedSet({ windows, statuses, exited }), jobs: [] });
    const wsTitle = new Map(workspaces.map((w) => [w.id, w.title]));
    const tabWs = new Map(tabs.map((t) => [t.id, wsTitle.get(t.workspaceId ?? '') ?? '']));
    return runningRows(tree, (id) => statuses[id]?.status, filter, (tabId) => tabWs.get(tabId) ?? '');
  }, [tabs, windows, statuses, exited, workspaces, filter]);
  const wins = rows.filter((r): r is Extract<RunningRow, { kind: 'win' }> => r.kind === 'win');
  const pick = (i: number) => {
    const r = wins[i];
    if (!r) return;
    close();
    revealWindow(r.winId);
  };
  const nav = useListKeys(wins.length, pick);
  let wi = -1;
  return (
    <div className="tb-list" data-testid="running-list">
      <input
        autoFocus
        className="tb-filter"
        placeholder="Filter sessions"
        aria-label="Filter sessions"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={nav.onKeyDown}
        data-testid="running-filter"
      />
      <div role="tree" aria-label="Running sessions">
        {wins.length === 0 && <p className="v-note">{filter ? 'No running session matches.' : 'No Claude session is running.'}</p>}
        {rows.map((r) => {
          if (r.kind === 'tab') {
            return (
              <div key={`t:${r.tabId}`} className="tb-tab" role="presentation" data-testid="running-tab">
                {r.workspace && <span className="tb-ws" data-testid="running-ws">{r.workspace} › </span>}
                {r.title}
              </div>
            );
          }
          wi += 1;
          const i = wi;
          return (
            <div
              key={r.winId}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-selected={i === nav.active}
              className={i === nav.active ? 'tb-item active' : 'tb-item'}
              style={{ paddingLeft: 8 + (r.depth - 1) * 16 }}
              onMouseEnter={() => nav.setActive(i)}
              onClick={() => pick(i)}
              data-testid="running-item"
              data-win={r.winId}
            >
              <StatusDot status={r.status ?? 'unknown'} />
              <span className="tb-item-title">{r.name}</span>
              <span className="tb-item-why">{statusText(statuses[r.winId], now)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
