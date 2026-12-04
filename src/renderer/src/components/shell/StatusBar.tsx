import { Loader } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { WinStatus } from '../../../../shared/status';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { useMetaView } from '../../meta';
import { useProviders } from '../../providers';
import { useJira } from '../../jira';
import { revealWindow } from '../TabView';
import { StatusDot } from '../ui';
import { sortedTabs } from '../../../../shared/sessionsTree';

function hhmm(t: number | string | null | undefined): string | null {
  if (t === null || t === undefined) return null;
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return null;
  return d.toTimeString().slice(0, 5);
}

/** The first window (in the tree's tab order, then window order) whose status is `status`. */
function firstWith(status: WinStatus): string | null {
  const st = useAnubis.getState();
  const tabIndex = new Map(sortedTabs(st.tabs).map((t, i) => [t.id, i]));
  const wins = st.windows
    .filter((w) => st.statuses[w.id]?.status === status)
    .sort((a, b) => (tabIndex.get(a.tabId) ?? 0) - (tabIndex.get(b.tabId) ?? 0));
  return wins[0]?.id ?? null;
}

/**
 * The 24 px status bar: live counts (each focuses the first such window), META's snapshot time,
 * Jira's last sync, and the Claude Code version (read once by main).
 */
export function StatusBar() {
  const busy = useAnubis((s) => s.windows.filter((w) => s.statuses[w.id]?.status === 'busy').length);
  const needs = useAnubis((s) => s.windows.filter((w) => s.statuses[w.id]?.status === 'needs-you').length);
  const jobs = useUi((s) => s.jobsReady);
  const meta = useMetaView((s) => s.view);
  const jiraAt = useJira((s) => s.syncedAt);
  // Background polls show a small spinner in their item.
  const metaLoading = useMetaView((s) => s.loading);
  const planner = useProviders((s) => s.planner);
  const source = meta?.ok && meta.provider ? meta.provider.name : 'META';
  const jiraLoading = useJira((s) => s.loading);
  const [claude, setClaude] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    void window.anubis.app.info().then(
      (i) => setClaude(i.claudeVersion),
      () => setClaude(null),
    );
  }, []);

  const metaAt = meta?.ok ? hhmm(meta.generatedAt ?? meta.fetchedAt) : null;
  const go = (id: string | null) => id && revealWindow(id);

  return (
    <footer className="statusbar" data-testid="statusbar">
      <button type="button" className="sb-item" disabled={!busy} onClick={() => go(firstWith('busy'))} data-testid="sb-busy" title="Focus the first busy window">
        <StatusDot status="busy" testId="sb-dot" />
        {busy} busy
      </button>
      <button type="button" className="sb-item" disabled={!needs} onClick={() => go(firstWith('needs-you'))} data-testid="sb-needs" title="Focus the first window that needs you">
        <StatusDot status="needs-you" testId="sb-dot" />
        {needs} needs you
      </button>
      <button
        type="button"
        className="sb-item"
        disabled={!jobs.count || !jobs.firstWinId}
        onClick={() => go(jobs.firstWinId)}
        data-testid="sb-jobs"
        title="Focus the orchestrator of the first ready job"
      >
        <StatusDot status="ghost" testId="sb-dot" />
        {jobs.count} {jobs.count === 1 ? 'job' : 'jobs'} ready
      </button>
      <span className="sb-grow" />
      {!(meta && !meta.ok && meta.notConfigured) && (
        <span className="sb-item static" data-testid="sb-meta" title={meta && !meta.ok ? meta.error : `${source}'s snapshot time`}>
          {metaLoading && <Loader size={10} className="spin sb-spin" aria-label="loading" data-testid="sb-meta-spin" />}
          {source} {metaAt ?? '—'}
        </span>
      )}
      {planner && planner.queued > 0 && (
        <span className="sb-item static" data-testid="sb-planner" title={`Lines waiting for ${planner.name}'s planner session to be idle`}>
          Planner: {planner.queued} queued
        </span>
      )}
      <span className="sb-item static" data-testid="sb-jira" title="Jira: last sync">
        {jiraLoading && <Loader size={10} className="spin sb-spin" aria-label="loading" data-testid="sb-jira-spin" />}
        Jira {hhmm(jiraAt) ?? '—'}
      </span>
      <span className="sb-item static" data-testid="sb-claude" title="claude --version, read at start">
        Claude Code {claude === undefined ? '…' : (claude ?? 'not found')}
      </span>
    </footer>
  );
}
