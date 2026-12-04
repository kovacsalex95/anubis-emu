import { Plus, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { shortenHome } from '../../../../shared/paths';
import type { ItemKind } from '../../../../shared/workspaceItems';
import { IconButton, KeyTag } from '../../components/ui';
import { useProjectList } from '../../projects';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { removeItem } from '../../workspaceItems';

const TITLES: Record<ItemKind, string> = { projects: 'Projects', dirs: 'Folders', jira: 'Jira' };

/**
 * The shown workspace's items, above the Sessions tree: three short lists, each with `+` (the picker, on that
 * section) and `×` per item. Removing an item never closes a tab or ends a session.
 */
export function WorkspaceItemsPanel() {
  const wsId = useAnubis((s) => s.activeWorkspaceId);
  const items = useAnubis(useShallow((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.items));
  const home = useAnubis((s) => s.home);
  const { projects } = useProjectList();
  if (!items) return null;
  const label = (kind: ItemKind, v: string) => {
    if (kind === 'dirs') return <span className="row-name">{shortenHome(v, home)}</span>;
    const title = kind === 'projects' ? projects.find((p) => p.key === v)?.title : undefined;
    return (
      <>
        <KeyTag>{v}</KeyTag>
        {title && <span className="row-name">{title}</span>}
      </>
    );
  };
  return (
    <div className="ws-items" data-testid="ws-items">
      {(Object.keys(TITLES) as ItemKind[]).map((kind) => (
        <div key={kind} className="ws-items-group" data-testid={`ws-items-${kind}`}>
          <div className="ws-items-head">
            <span>{TITLES[kind]}</span>
            <IconButton icon={Plus} size="sm" label={`Add ${TITLES[kind].toLowerCase()} to this workspace`} testId={`ws-items-add-${kind}`} onClick={() => useUi.getState().openItems({ workspaceId: wsId, section: kind })} />
          </div>
          {items[kind].map((v) => (
            <div key={v} className="ws-item" data-testid="ws-item" data-kind={kind} data-value={v}>
              {label(kind, v)}
              <IconButton icon={X} size="sm" label={`Remove ${v} from this workspace`} testId="ws-item-remove" onClick={() => void removeItem(wsId, kind, v)} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
