import { useEffect, useState } from 'react';
import type { UpgradePlan } from '../../../../shared/provider';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { DIST } from '../../distribution';
import { useProviders } from '../../providers';

type Plan = Extract<UpgradePlan, { ok: true }>;

const OP_LABEL = { add: '+', change: '~', remove: '−' } as const;

/**
 * Settings → Integrations → Providers → "Install META…". The folder (new or empty; default `<first work folder>/meta`),
 * the work folders, the Jira site and the number of active projects. Anubis copies the template, writes
 * `config.toml`, makes the first commit and makes it the active provider; then it offers the import. The folder is
 * where the shells run (inside WSL on Windows).
 */
export function MetaInstall() {
  const settings = useAnubis((s) => s.settings);
  const roots = settings?.workspaceRoots ?? [];
  const [open, setOpen] = useState(false);
  const [dir, setDir] = useState('');
  const [rootsText, setRootsText] = useState('');
  const [site, setSite] = useState('');
  const [capacity, setCapacity] = useState(4);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [installed, setInstalled] = useState(false);

  const start = () => {
    setDir(roots[0] ? `${roots[0].replace(/\/+$/, '')}/meta` : '');
    setRootsText(roots.join('\n'));
    setSite(settings?.jira.site ?? '');
    setCapacity(4);
    setMsg('');
    setInstalled(false);
    setOpen(true);
  };
  const install = async () => {
    const list = rootsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!dir.startsWith('/')) return setMsg('The folder must be an absolute path.');
    if (list.length === 0 || list.some((r) => !r.startsWith('/'))) return setMsg('Give at least one work folder, each an absolute path.');
    setBusy(true);
    setMsg('Installing…');
    const r = await window.anubis.providers.metaInstall({ dir: dir.trim(), roots: list, jiraSite: site.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), capacity });
    setBusy(false);
    await useProviders.getState().load();
    if (!r.ok) return setMsg(r.error);
    setInstalled(true);
    setMsg(`META is installed in ${r.dir} and is the active provider.${r.warning ? ` ${r.warning}.` : ''}`);
  };

  if (!open)
    return (
      <button type="button" className="btn" onClick={start} data-testid="meta-install">
        Install META…
      </button>
    );
  return (
    <div className="hook-preview" data-testid="meta-install-form">
      {!installed && (
        <>
          <label>
            Folder (new or empty)
            <input value={dir} onChange={(e) => setDir(e.target.value)} data-testid="meta-install-dir" />
          </label>
          <label>
            Work folders (one per line)
            <textarea rows={Math.max(2, rootsText.split('\n').length)} value={rootsText} onChange={(e) => setRootsText(e.target.value)} data-testid="meta-install-roots" />
          </label>
          <label>
            Jira site (optional)
            <input value={site} placeholder="your-site.atlassian.net" onChange={(e) => setSite(e.target.value)} data-testid="meta-install-site" />
          </label>
          <label>
            Active projects at once
            <input type="number" min={1} max={20} value={capacity} onChange={(e) => setCapacity(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} data-testid="meta-install-capacity" />
          </label>
          <p className="hint">{DIST.title} copies its META template there, writes config.toml, runs git init and makes the first commit.</p>
        </>
      )}
      {msg && (
        <p className="hint" data-testid="meta-install-msg">
          {msg}
        </p>
      )}
      <div className="f-row">
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          {installed ? 'Close' : 'Cancel'}
        </button>
        {!installed && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void install()} data-testid="meta-install-confirm">
            Install
          </button>
        )}
        {installed && (
          <button type="button" className="btn primary" onClick={() => useUi.getState().openDialog('provider-import')} data-testid="meta-install-import">
            Import existing work…
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The upgrade review. Lists the code files that change (data is never touched), refuses while any of them
 * has uncommitted changes, and applies only what was shown (the fingerprint). `onTrust` offers to use an upgraded
 * folder that is not a provider yet.
 */
export function MetaUpgrade({ dir, onDone, onTrust }: { dir: string; onDone: () => void; onTrust?: (dir: string) => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const look = async () => {
    setMsg('');
    const p = await window.anubis.providers.metaPlan(dir);
    if (!p.ok) return setMsg(p.error);
    setPlan(p);
  };
  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    const r = await window.anubis.providers.metaUpgrade(plan.dir, plan.fingerprint);
    setBusy(false);
    await useProviders.getState().load();
    if (!r.ok) return setMsg(r.error);
    setDone(true);
    setMsg(
      `Upgraded to version ${r.to}.${r.migrated.length ? ` Migrated: ${r.migrated.join('; ')}.` : ''}${r.committed ? ' Committed.' : ''}${r.warning ? ` ${r.warning}.` : ''}`,
    );
  };

  useEffect(() => void look(), [dir]);

  if (!plan && !msg) return <p className="hint">Reading {dir}…</p>;
  return (
    <div className="hook-preview" data-testid="meta-upgrade-plan">
      {plan && !done && (
        <>
          <p>
            Upgrade <code>{plan.dir}</code> from version {plan.from} to {plan.to}.{' '}
            {plan.from >= plan.to ? 'It is up to date.' : `${plan.changes.length} code file(s) change; projects, journal, inbox, reports, state and config.toml are not touched (a migration may edit one config.toml line).`}
          </p>
          {plan.changes.length > 0 && (
            <pre className="diff" data-testid="meta-upgrade-files">
              {plan.changes.map((c) => `${OP_LABEL[c.op]} ${c.path}${c.path === '.claude/settings.json' ? '   (replaced by the template\'s permissions)' : ''}`).join('\n')}
            </pre>
          )}
          {plan.dirty.length > 0 && (
            <p className="error" data-testid="meta-upgrade-dirty">
              Uncommitted changes in code files: {plan.dirty.join(', ')}. Commit or discard them first.
            </p>
          )}
        </>
      )}
      {msg && (
        <p className={done ? 'hint' : 'error'} data-testid="meta-upgrade-msg">
          {msg}
        </p>
      )}
      <div className="f-row">
        <button type="button" className="btn" onClick={onDone}>
          {done ? 'Close' : 'Cancel'}
        </button>
        {plan && !done && (
          <button
            type="button"
            className="btn primary"
            disabled={busy || plan.dirty.length > 0 || plan.from >= plan.to}
            onClick={() => void apply()}
            data-testid="meta-upgrade-confirm"
          >
            Upgrade
          </button>
        )}
        {done && plan && !plan.providerId && onTrust && (
          <button type="button" className="btn primary" onClick={() => onTrust(plan.dir)} data-testid="meta-upgrade-trust">
            Use it as the provider…
          </button>
        )}
      </div>
    </div>
  );
}
