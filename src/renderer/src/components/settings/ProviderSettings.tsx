import { useEffect, useState } from 'react';
import type { ProviderPreview } from '../../../../shared/provider';
import { useProviders } from '../../providers';
import { MetaInstall, MetaUpgrade } from './MetaSettings';
import { pickFolder } from '../../folders';

type Preview = Extract<ProviderPreview, { ok: true }>;

/**
 * Settings → Providers. Adding a provider shows its name, the exact commands and the planner patterns;
 * nothing runs until "Trust" is clicked. A provider whose files changed is paused until it is reviewed again.
 */
export function ProviderSettings() {
  const list = useProviders((s) => s.list);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [dir, setDir] = useState('');
  const [msg, setMsg] = useState('');
  /** The folder whose upgrade is being reviewed (a provider's, or one typed in below). */
  const [upgrading, setUpgrading] = useState<string | null>(null);
  useEffect(() => void useProviders.getState().load(), []);

  const look = async (folder: string) => {
    setMsg('');
    if (!folder.startsWith('/')) return setMsg('The folder must be an absolute path.');
    const p = await window.anubis.providers.preview(folder);
    if (!p.ok) return setMsg(p.error);
    setPreview(p);
  };
  const pick = async () => {
    const f = await pickFolder(dir.trim() || undefined);
    if (f) {
      setDir(f);
      await look(f);
    }
  };
  const trust = async () => {
    if (!preview) return;
    const r = await window.anubis.providers.trust(preview.dir, preview.fingerprint);
    setPreview(null);
    setMsg(r.ok ? `${preview.name} is trusted.` : r.error);
    await useProviders.getState().load();
  };
  const done = async (r: Promise<{ ok: true } | { ok: false; error: string }>) => {
    const res = await r;
    if (!res.ok) setMsg(res.error);
    await useProviders.getState().load();
  };

  return (
    <div className="providers" data-testid="providers">
      <p className="hint">
        A provider is an outside program that brings projects and actions (META is one). One is active at a time;
        without one, the built-in project list is used.
      </p>
      {list.length === 0 && <p className="hint">No provider.</p>}
      {list.map((p) => (
        <div key={p.id} className="provider-row" data-testid="provider" data-id={p.id} data-state={p.state}>
          <label className="check">
            <input
              type="radio"
              name="active-provider"
              checked={p.active}
              onChange={() => void done(window.anubis.providers.setActive(p.id))}
              data-testid="provider-active"
            />
            <strong>{p.name}</strong> {p.bundled && <span className="hint" data-testid="provider-bundled">(ships with the app)</span>} <code>{p.dir}</code>
          </label>
          {p.state === 'paused' && (
            <p className="error" data-testid="provider-paused">
              Changed since you trusted it: review ({p.changed.join(', ')}).
            </p>
          )}
          {p.state === 'missing' && <p className="error">{p.error}</p>}
          {p.upgrade && (
            <p className="hint" data-testid="provider-upgrade">
              Upgrade available: version {p.upgrade.from} → {p.upgrade.to}.
            </p>
          )}
          {p.upgrade && upgrading !== p.dir && (
            <button type="button" className="btn" onClick={() => setUpgrading(p.dir)} data-testid="provider-upgrade-open">
              Upgrade…
            </button>
          )}
          {upgrading === p.dir && <MetaUpgrade dir={p.dir} onDone={() => setUpgrading(null)} />}
          <div className="f-row">
            {p.planner && (
              <label className="check" title="Submit the provider's declared commands in its planner session (only lines that match its patterns)">
                <input type="checkbox" checked={p.autoSubmit} onChange={(e) => void done(window.anubis.providers.setAutoSubmit(p.id, e.target.checked))} data-testid="provider-autosubmit" />
                Submit its commands automatically
              </label>
            )}
            {p.state === 'paused' && (
              <button type="button" className="btn" onClick={() => void look(p.dir)} data-testid="provider-review">
                Review…
              </button>
            )}
            {!p.bundled && (
              <button type="button" className="btn danger" onClick={() => void done(window.anubis.providers.remove(p.id))} data-testid="provider-remove" title="Forget it (the folder stays)">
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
      {list.some((p) => p.active) && (
        <button type="button" className="link" onClick={() => void done(window.anubis.providers.setActive(''))} data-testid="provider-none">
          Use the built-in list instead
        </button>
      )}
      {!preview && (
        <div className="f-row">
          <input value={dir} placeholder="/path/to/provider" onChange={(e) => setDir(e.target.value)} data-testid="provider-dir" />
          <button type="button" className="btn" onClick={() => void look(dir.trim())} data-testid="provider-look">
            Look
          </button>
          <button type="button" className="btn" onClick={() => void pick()} data-testid="provider-add">
            Add provider…
          </button>
          <button
            type="button"
            className="btn"
            title="Upgrade a META folder made from an older template to this version"
            onClick={() => (dir.trim().startsWith('/') ? setUpgrading(dir.trim()) : setMsg('Type the META folder first.'))}
            data-testid="provider-upgrade-dir"
          >
            Upgrade a META folder…
          </button>
        </div>
      )}
      {upgrading !== null && !list.some((p) => p.dir === upgrading) && (
        <MetaUpgrade
          key={upgrading}
          dir={upgrading}
          onDone={() => setUpgrading(null)}
          onTrust={(d) => {
            setUpgrading(null);
            void look(d);
          }}
        />
      )}
      {!preview && <MetaInstall />}
      {preview && (
        <div className="hook-preview" data-testid="provider-preview">
          <p>
            <strong>{preview.name}</strong> {preview.description}
          </p>
          {preview.changed && preview.changed.length > 0 && <p className="error">Changed since trusted: {preview.changed.join(', ')}</p>}
          <p>It will run, in {preview.dir}, with no shell:</p>
          <pre className="diff" data-testid="provider-commands">
            {`snapshot: ${JSON.stringify(preview.commands.snapshot)}\naction:   ${JSON.stringify(preview.commands.action)}`}
          </pre>
          {preview.planner && (
            <>
              <p>
                Its planner session <strong>{preview.planner.sessionName}</strong> may be sent lines matching only:
              </p>
              <pre className="diff" data-testid="provider-patterns">
                {preview.planner.typePatterns.join('\n') || '(none)'}
              </pre>
            </>
          )}
          <p className="hint">Files checked on every run: {preview.files.map((f) => f.path).join(', ')}</p>
          <div className="f-row">
            <button type="button" className="btn" onClick={() => setPreview(null)}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={() => void trust()} data-testid="provider-trust">
              Trust {preview.name}
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p className="hint" data-testid="provider-msg">
          {msg}
        </p>
      )}
    </div>
  );
}
