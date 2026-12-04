import { useState } from 'react';
import { orchestratorMenu, projectActions } from '../../../shared/projectModel';
import { contextOf, openOrchestrator, runProjectAction, useProjectList } from '../projects';
import { useAnubis } from '../store';
import { newShellWindow } from '../actions';
import { KeyTag } from './ui';

/**
 * What an empty tab of a project shows (a tab a workspace made for one of its projects' orchestrators): the project,
 * and one button. A tab named after a further orchestrator (`<KEY> · orch <label>`) starts, resumes or shows that one;
 * any other gets the project's main button (Start, Continue or Focus), as in the Projects view.
 */
export function ProjectTabCard({ tabId }: { tabId: string }) {
  const tab = useAnubis((s) => s.tabs.find((t) => t.id === tabId));
  // Re-rendered when windows or their status change, so the button follows.
  useAnubis((s) => s.statuses);
  const list = useProjectList();
  const [note, setNote] = useState('');
  const p = list.projects.find((x) => x.key === tab?.projectKey);
  if (!tab?.projectKey) return null;
  if (!p) {
    return (
      <div className="watermark project-tab" data-testid="project-tab">
        <p>
          <KeyTag>{tab.projectKey}</KeyTag> is not in the project list.
        </p>
      </div>
    );
  }
  const ctx = contextOf(p);
  const orchIdx = ctx.orchestrators.findIndex((o) => o.sessionName === (tab.orchestrator ?? tab.title) && o.label !== null);
  const orch = orchIdx >= 0 ? orchestratorMenu(ctx)[orchIdx] : undefined;
  const main = projectActions(p, ctx, list.can, list.by).find((a) => a.primary);
  const show = (n: string | null) => setNote(n ?? '');
  return (
    <div className="watermark project-tab" data-testid="project-tab" data-key={p.key} data-orchestrator={tab.orchestrator ?? ''}>
      <p>
        <KeyTag>{p.key}</KeyTag> {p.title}
      </p>
      {orch ? (
        <button type="button" className="btn primary" data-testid="project-tab-main" onClick={() => void openOrchestrator(p, ctx.orchestrators[orchIdx]!.label, orch.act, orch.winId).then(show)}>
          {orch.act === 'start' ? 'Start' : orch.act === 'resume' ? 'Resume' : 'Focus'} {orch.label}
        </button>
      ) : (
        main && (
          <button type="button" className="btn primary" title={main.title} data-testid="project-tab-main" onClick={() => void runProjectAction(p, main).then(show)}>
            {main.label}
          </button>
        )
      )}
      <button type="button" className="btn" onClick={() => void newShellWindow(tabId)}>
        New shell
      </button>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}
