import { useState } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { MAX_ROOTS } from '../../../../shared/state';
import { IconButton } from '../ui';
import { pickFolder } from '../../folders';

/** The work folders, as a list: add by picker or by typing, remove, reorder. */
export function RootsEditor({ roots, onChange }: { roots: string[]; onChange(next: string[]): void }) {
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState('');
  const add = (p: string) => {
    const v = p.trim().replace(/\/+$/, '') || '/';
    if (!v.startsWith('/')) return setErr('A work folder must be an absolute path (starting with /).');
    if (roots.includes(v)) return setErr('That folder is already in the list.');
    if (roots.length >= MAX_ROOTS) return setErr(`At most ${MAX_ROOTS} work folders.`);
    setErr('');
    setTyped('');
    onChange([...roots, v]);
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...roots];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="roots" data-testid="roots">
      {roots.length === 0 && <p className="hint">No work folder yet.</p>}
      <ul className="roots-list">
        {roots.map((r, i) => (
          <li key={r} className="roots-item" data-testid="root-item">
            <span className="roots-path" title={r}>
              {r}
            </span>
            <IconButton icon={ArrowUp} label={`Move ${r} up`} size="sm" disabled={i === 0} onClick={() => move(i, -1)} />
            <IconButton icon={ArrowDown} label={`Move ${r} down`} size="sm" disabled={i === roots.length - 1} onClick={() => move(i, 1)} />
            <IconButton icon={X} label={`Remove ${r}`} size="sm" onClick={() => onChange(roots.filter((x) => x !== r))} testId="root-remove" />
          </li>
        ))}
      </ul>
      <div className="f-row">
        <input
          value={typed}
          placeholder="/home/you/dev"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add(typed);
            }
          }}
          data-testid="root-input"
          aria-label="Work folder path"
        />
        <button type="button" className="btn" onClick={() => add(typed)} disabled={!typed.trim()} data-testid="root-add">
          Add
        </button>
        <button
          type="button"
          className="btn"
          onClick={() =>
            void pickFolder(roots[0]).then((p) => {
              if (p) add(p);
            })
          }
        >
          Browse…
        </button>
      </div>
      {err && <p className="error">{err}</p>}
    </div>
  );
}
