import { useEffect, useState } from 'react';
import { DIST } from '../../distribution';
import type { HookKind, HookPreview, HookStatus } from '../../../../shared/integrationsApi';

const ALL = 4;

/**
 * Settings → Integrations → Claude Code hook. Shows the exact `~/.claude/settings.json` diff (where Claude Code runs:
 * inside WSL on Windows) and writes it only on a click of the confirm button. META's own hook entries are left alone
 * unless the user replaces them.
 */
export function HookSettings() {
  const [st, setSt] = useState<HookStatus | null>(null);
  const [preview, setPreview] = useState<Extract<HookPreview, { ok: true }> | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = () => void window.anubis.integrations.hookStatus().then(setSt);
  useEffect(refresh, []);

  const ask = async (kind: HookKind) => {
    setMsg('');
    const p = await window.anubis.integrations.hookPreview(kind);
    if (!p.ok) return setMsg(p.error);
    if (!p.changed && kind === 'remove') return setMsg('The hook is not in settings.json: nothing to remove.');
    setPreview(p);
  };
  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    const r = await window.anubis.integrations.hookApply(preview.kind, preview.baseHash);
    setBusy(false);
    setPreview(null);
    setMsg(r.ok ? (preview.kind !== 'remove' ? `${preview.kind === 'replace' ? 'Replaced.' : 'Installed.'}${r.backup ? ` The old file is kept as ${r.backup}.` : ''}` : `Removed.${r.backup ? ` Backup: ${r.backup}.` : ''}`) : r.error);
    refresh();
  };

  if (!st) return <p className="hint">Reading the hook…</p>;
  const full = st.installed.length === ALL;
  const state = full ? (st.handlerCurrent ? 'installed' : 'installed (handler out of date: install again)') : st.installed.length ? `partly installed (${st.installed.join(', ')})` : 'not installed';
  return (
    <div className="hook" data-testid="hook">
      <p className="hint">
        {DIST.title} reads needs-you and turn ends from its own Claude Code hook, which appends one line per event to{' '}
        <code>{st.eventsDir}</code>. Without it, windows show busy and idle only.
      </p>
      <p data-testid="hook-state">
        Claude Code hook: <strong>{state}</strong>
      </p>
      {st.python === null && (
        <p className="error" data-testid="hook-python">
          python3 was not found where the shells run. The hook needs it; until then the status falls back to busy / idle only.
        </p>
      )}
      {st.settingsError && <p className="error">{st.settingsPath}: {st.settingsError}. Fix it before installing.</p>}
      {st.metaEvents.length > 0 && (
        <p className="hint" data-testid="hook-meta">
          META's own hook is also installed ({st.metaEvents.join(', ')}). Both can run side by side, or {DIST.title}'s can
          replace it (an orchestrator can read {DIST.title}'s log too).
        </p>
      )}
      {!preview && (
        <div className="f-row">
          <button type="button" className="btn" onClick={() => void ask('install')} disabled={st.python === null || !!st.settingsError} data-testid="hook-install">
            {full && st.handlerCurrent ? 'Reinstall hook…' : 'Install hook…'}
          </button>
          {st.metaEvents.length > 0 && (
            <button type="button" className="btn" onClick={() => void ask('replace')} disabled={st.python === null || !!st.settingsError} data-testid="hook-replace">
              Replace META's hook…
            </button>
          )}
          {st.installed.length > 0 && (
            <button type="button" className="btn danger" onClick={() => void ask('remove')} data-testid="hook-remove">
              Remove hook…
            </button>
          )}
        </div>
      )}
      {preview && (
        <div className="hook-preview" data-testid="hook-preview">
          <p>
            {preview.changed
              ? preview.kind === 'replace'
                ? `This changes ${preview.settingsPath} as shown: META's scripts/events.py entries go, ${DIST.title}'s come in (other hooks stay as they are; a backup is kept):`
                : `This changes ${preview.settingsPath} as shown (other hooks stay as they are; a backup is kept):`
              : `${preview.settingsPath} already has the entries; only the handler file is copied.`}
          </p>
          {preview.changed && (
            <pre className="diff" data-testid="hook-diff">
              {preview.diff.map((l, i) => (
                <span key={i} className={l.op === '+' ? 'diff-add' : l.op === '-' ? 'diff-del' : 'diff-ctx'}>
                  {l.op} {l.text}
                  {'\n'}
                </span>
              ))}
            </pre>
          )}
          <div className="f-row">
            <button type="button" className="btn" onClick={() => setPreview(null)}>
              Cancel
            </button>
            <button type="button" className={preview.kind === 'remove' ? 'btn danger' : 'btn primary'} disabled={busy} onClick={() => void apply()} data-testid="hook-confirm">
              {preview.kind === 'install' ? 'Install' : preview.kind === 'replace' ? 'Replace' : 'Remove'}
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p className="hint" data-testid="hook-msg">
          {msg}
        </p>
      )}
    </div>
  );
}
