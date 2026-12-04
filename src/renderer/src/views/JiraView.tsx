import { useEffect, useState, type KeyboardEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { JiraIssueResult } from '../../../shared/jira';
import { useMetaView } from '../meta';
import { useJira } from '../jira';
import { useUi } from '../ui';
import { useAnubis } from '../store';
import { jiraTone, metaTone } from '../statusColors';
import { Chip, IconButton, KeyTag, Row, SectionHeader } from '../components/ui';
import { typeMetaCommand } from './projects/metaCommand';
import { RefreshButton } from '../components/ui/RefreshButton';
import { useProjects } from '../projects';
import { useProjectsMode } from '../providers';
import { pruneHidden, splitHidden } from '../../../shared/viewsModel';

type SprintIssue = { key: string; summary: string; status: string; statusCategory: string; url: string };

/**
 * The Jira view: the user's open sprint issues, one compact line each (key, Jira status chip by category,
 * summary, META's badge in META's tone), the detail on click. Hide / Unhide go to `settings.jira.hidden`, which
 * drops keys no longer in the sprint at each good load. All text nodes.
 */
export function JiraView() {
  const sprint = useJira((s) => s.sprint);
  const loading = useJira((s) => s.loading);
  const hiddenKeys = useAnubis((s) => s.settings?.jira.hidden);
  const [open, setOpen] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const meta = useMetaView((s) => s.view);
  const metaStatus = (key: string) => (meta?.ok ? meta.projects.find((p) => p.key === key)?.status : undefined);

  useEffect(() => {
    if (!sprint?.ok || !hiddenKeys) return;
    const kept = pruneHidden(hiddenKeys, sprint.issues.map((i) => i.key));
    if (kept) useAnubis.getState().setJiraHidden(kept);
  }, [sprint, hiddenKeys]);

  const setHidden = (key: string, hide: boolean) => {
    const cur = useAnubis.getState().settings?.jira.hidden ?? [];
    useAnubis.getState().setJiraHidden(hide ? [...cur, key] : cur.filter((k) => k !== key));
  };

  const split = sprint?.ok ? splitHidden(sprint.issues, hiddenKeys ?? []) : null;
  const row = (i: SprintIssue, hidden: boolean) => (
    <IssueRow
      key={i.key}
      i={i}
      hidden={hidden}
      metaStatus={metaStatus(i.key)}
      open={open === i.key}
      onToggle={() => setOpen(open === i.key ? null : i.key)}
      onHide={() => setHidden(i.key, !hidden)}
    />
  );

  return (
    <>
      <SectionHeader title="Jira" />
      <div className="view-body" data-testid="jira-panel">
        <SectionHeader variant="group" title="Sprint" count={split?.shown.length}>
          <RefreshButton
            label="Refresh Jira"
            loading={loading}
            at={sprint?.ok ? sprint.fetchedAt : null}
            error={sprint && !sprint.ok && sprint.kind !== 'not-configured' ? sprint.error : null}
            onClick={() => void useJira.getState().load(true)}
            testId="jira-refresh"
          />
        </SectionHeader>
        {!sprint && <p className="v-note">Loading…</p>}
        {sprint && !sprint.ok && (
          <p className={sprint.kind === 'not-configured' ? 'v-note' : 'v-note error'} data-testid="jira-error">
            {sprint.error}{' '}
            {(sprint.kind === 'not-configured' || sprint.kind === 'token-rejected') && (
              <button type="button" className="link" onClick={() => useUi.getState().openSettings('jira')}>
                Settings
              </button>
            )}
          </p>
        )}
        {sprint?.ok && sprint.truncated && <p className="v-note">Showing the first {sprint.issues.length} issues of the sprint.</p>}
        {sprint?.ok && sprint.issues.length === 0 && <p className="v-note">No open issues assigned to you in an open sprint.</p>}
        {split && split.shown.length === 0 && split.hidden.length > 0 && <p className="v-note">Every issue is hidden.</p>}
        {split?.shown.map((i) => row(i, false))}
        {split && showHidden && split.hidden.map((i) => row(i, true))}
        {split && split.hidden.length > 0 && (
          <div className="p-footer" data-testid="jira-footer">
            <span>Hidden:</span>
            <button type="button" className={showHidden ? 'link on' : 'link'} aria-pressed={showHidden} data-testid="jira-show-hidden" onClick={() => setShowHidden(!showHidden)}>
              {split.hidden.length}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function IssueRow({
  i,
  hidden,
  metaStatus,
  open,
  onToggle,
  onHide,
}: {
  i: SprintIssue;
  hidden: boolean;
  metaStatus: string | undefined;
  open: boolean;
  onToggle: () => void;
  onHide: () => void;
}) {
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggle();
    }
  };
  return (
    <div className="p-item" data-testid="jira-issue" data-key={i.key} data-hidden={hidden || undefined}>
      <Row
        role="button"
        tabIndex={0}
        aria-expanded={open}
        dim={hidden}
        onClick={onToggle}
        onKeyDown={onKey}
        className="p-row"
        actions={
          <IconButton
            icon={hidden ? Eye : EyeOff}
            size="sm"
            label={hidden ? `Unhide ${i.key}` : `Hide ${i.key}`}
            testId={hidden ? 'jira-unhide' : 'jira-hide'}
            onClick={(e) => {
              e.stopPropagation();
              onHide();
            }}
          />
        }
      >
        <KeyTag>{i.key}</KeyTag>
        <Chip tone={jiraTone(i.statusCategory)} title={`Jira status (category: ${i.statusCategory || 'unknown'})`} testId="jira-status">
          {i.status}
        </Chip>
        <span className="row-name" title={i.summary}>
          {i.summary}
        </span>
        {metaStatus && (
          <Chip tone={metaTone(metaStatus)} title={`META: ${metaStatus}`} testId="jira-meta-badge">
            META
          </Chip>
        )}
      </Row>
      {open && <IssueDetail issueKey={i.key} url={i.url} summary={i.summary} />}
    </div>
  );
}

function IssueDetail({ issueKey, url, summary }: { issueKey: string; url: string; summary: string }) {
  const [res, setRes] = useState<JiraIssueResult | null>(null);
  // Without a provider, "Add to projects" (prefilled from the issue); with one, Start through it.
  const builtin = useProjectsMode() === 'builtin';
  const metaView = useMetaView((s) => s.view);
  const inProjects = useProjects((s) => s.list.find((p) => p.key === issueKey || p.jiraKey === issueKey)?.key ?? null);
  const [note, setNote] = useState('');
  useEffect(() => {
    void window.anubis.jira.issue(issueKey).then(setRes);
  }, [issueKey]);
  return (
    <div className="p-detail" data-testid="jira-detail">
      {!res && <p className="p-sub">Loading…</p>}
      {res && !res.ok && <p className="p-sub error">{res.error}</p>}
      {res?.ok && (
        <>
          <div className="p-sub">{[res.issue.status, res.issue.priority, res.issue.parent && `parent ${res.issue.parent}`].filter(Boolean).join(' · ')}</div>
          <pre className="jira-text" data-testid="jira-description">
            {res.issue.description || '(no description)'}
          </pre>
          {res.issue.links.map((l, n) => (
            <div key={n} className="p-sub">
              {l.relation} {l.key} {l.summary}
            </div>
          ))}
        </>
      )}
      <div className="p-btns">
        {!builtin && (
          <button type="button" className="btn" data-testid="jira-start-via-meta" title={metaView?.ok && metaView.provider ? `${metaView.provider.name} will write the opening prompt` : `META will write the opening prompt (/start ${issueKey})`} onClick={async () => setNote(await typeMetaCommand('start', issueKey))}>
            Start
          </button>
        )}
        {builtin && !inProjects && (
          <button
            type="button"
            className="btn"
            data-testid="jira-add-project"
            onClick={() => useUi.getState().openProject({ originalKey: null, draft: { key: issueKey, title: summary, jiraKey: issueKey } })}
          >
            Add to projects
          </button>
        )}
        {builtin && inProjects && <span className="p-sub">In projects as {inProjects}</span>}
        {url && (
          <button type="button" className="btn" onClick={() => void window.anubis.openExternal(url)}>
            Open in Jira
          </button>
        )}
      </div>
      {note && <div className="p-sub">{note}</div>}
    </div>
  );
}
