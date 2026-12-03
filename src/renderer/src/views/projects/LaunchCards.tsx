import { useEffect, useState } from 'react';
import type { LaunchCard } from '../../../../shared/meta';
import { launchCard } from '../../meta';
import { KeyTag, SectionHeader } from '../../components/ui';

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

/** The launch cards META's `/start` writes, from main's push. Shared by the group and the row detail. */
export function useLaunchCards(): LaunchCard[] {
  const [cards, setCards] = useState<LaunchCard[]>([]);
  useEffect(() => {
    void window.anubis.meta.cards().then(setCards);
    return window.anubis.meta.onCards(setCards);
  }, []);
  return cards;
}

/**
 * "Ready to launch": META's orchestrator launch cards (moved here from the side panel; behaviour unchanged).
 * Shown only when there is one. Worker jobs live in the Sessions tree.
 */
export function LaunchCards({ cards }: { cards: LaunchCard[] }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (cards.length === 0) return null;
  return (
    <section data-testid="launch-cards">
      <SectionHeader variant="group" title="Ready to launch" count={cards.length} />
      {cards.map((c) => (
        <div key={c.file} className={c.error ? 'p-card bad' : 'p-card'} data-testid="launch-card">
          <div className="p-card-line">
            <KeyTag>{c.key}</KeyTag>
            <span className="row-name">{c.name ? `${c.name}, ready to launch` : basename(c.file)}</span>
          </div>
          <div className="p-sub mono">
            {[c.cwd, c.promptPath && `prompt ${basename(c.promptPath)}`, c.worktree && `worktree ${c.worktree}`, c.permissionMode && `mode ${c.permissionMode}`]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {(c.error ?? errors[c.file]) && <div className="p-sub error">{c.error ?? errors[c.file]}</div>}
          <div className="p-btns">
            <button
              type="button"
              className="btn primary"
              disabled={!!c.error}
              data-testid="card-launch"
              onClick={async () => {
                const res = await launchCard(c);
                setErrors((e) => ({ ...e, [c.file]: res.ok ? '' : res.error }));
              }}
            >
              Launch
            </button>
            <button type="button" className="btn" data-testid="card-dismiss" onClick={() => void window.anubis.meta.dismissCard(c.file)}>
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
