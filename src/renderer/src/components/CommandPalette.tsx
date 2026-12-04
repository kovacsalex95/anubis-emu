import { useMemo, useState } from 'react';
import { paletteFilter } from '../../../shared/palette';
import { commandList, type Command } from '../commands';
import { useUi } from '../ui';
import { Modal } from './ui';

/** Every action and every window, by typing a few letters of its name. ↑/↓ move, Enter runs, Esc closes. */
export function CommandPalette() {
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const all = useMemo(() => commandList(), []);
  const shown = useMemo(() => paletteFilter(query, all, (c) => c.label).slice(0, 50), [query, all]);
  const close = () => useUi.getState().openDialog(null);
  const run = (c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  };

  return (
    <Modal title="Commands" onClose={close} className="palette" testId="palette">
      <input
        value={query}
        placeholder="Type a command or a window name"
        aria-label="Command"
        aria-controls="palette-list"
        aria-activedescendant={shown[sel] ? `cmd-${sel}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setSel(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setSel((n) => Math.min(shown.length - 1, n + 1));
          else if (e.key === 'ArrowUp') setSel((n) => Math.max(0, n - 1));
          else if (e.key === 'Enter') run(shown[sel]);
          else return;
          e.preventDefault();
        }}
        data-testid="palette-input"
      />
      <div id="palette-list" role="listbox" aria-label="Commands" className="palette-list">
        {shown.length === 0 && <p className="hint">Nothing matches.</p>}
        {shown.map((c, n) => (
          <div
            key={c.id}
            id={`cmd-${n}`}
            role="option"
            aria-selected={n === sel}
            className={n === sel ? 'palette-item on' : 'palette-item'}
            onMouseEnter={() => setSel(n)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run(c)}
            data-testid="palette-item"
          >
            <span className="grow">{c.label}</span>
            {c.hint && <span className="menu-hint">{c.hint}</span>}
          </div>
        ))}
      </div>
    </Modal>
  );
}
