import { useEffect, useState } from 'react';
import type { JiraStatus } from '../../../shared/jira';
import { useUi } from '../ui';

/**
 * The token field sends the token to main once and is cleared; the page only ever
 * learns `tokenConfigured`. Storing is refused when safeStorage would keep it as plain text.
 */
export function JiraSettings() {
  const [st, setSt] = useState<JiraStatus | null>(null);
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState<'site' | 'gateway'>('site');
  const [cloudId, setCloudId] = useState('');
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const apply = (s: JiraStatus) => {
    setSt(s);
    setSite(s.site);
    setEmail(s.email);
    setMode(s.baseUrlMode);
    setCloudId(s.cloudId);
  };
  useEffect(() => {
    void window.anubis.jira.status().then(apply);
  }, []);

  const saveFields = async (): Promise<boolean> => {
    setErr('');
    const cleanSite = site.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
    if (!cleanSite) {
      setErr('Enter the Jira site, e.g. your-site.atlassian.net (the grey text is only an example).');
      return false;
    }
    try {
      apply(await window.anubis.jira.setSettings({ site: cleanSite, email: email.trim(), baseUrlMode: mode, cloudId: cloudId.trim().toLowerCase() }));
      return true;
    } catch {
      setErr('Not saved: the site must look like your-site.atlassian.net, the email like name@domain, the cloud id a UUID.');
      return false;
    }
  };

  if (!st) return <p className="hint">Loading…</p>;
  return (
    // Enter here must not submit the outer Settings form (it would close the dialog with the token unsent).
    <div className="jira-settings" data-testid="jira-settings" onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}>
      <label>
        Jira site
        <input value={site} placeholder="e.g. your-site.atlassian.net" onChange={(e) => setSite(e.target.value)} data-testid="jira-site" />
      </label>
      <label>
        Atlassian account email
        <input value={email} onChange={(e) => setEmail(e.target.value)} data-testid="jira-email" />
      </label>
      <label>
        Base URL
        <select value={mode} onChange={(e) => setMode(e.target.value as 'site' | 'gateway')} data-testid="jira-mode">
          <option value="site">the site (https://site/…): classic API token</option>
          <option value="gateway">the API gateway (api.atlassian.com/ex/jira/cloudId): scoped token</option>
        </select>
      </label>
      {mode === 'gateway' && (
        <label>
          Cloud id (from https://&lt;site&gt;/_edge/tenant_info)
          <input value={cloudId} onChange={(e) => setCloudId(e.target.value)} data-testid="jira-cloudid" />
        </label>
      )}
      <label>
        API token {st.tokenConfigured ? <span className="hint">(stored; type a new one to replace it)</span> : <span className="hint">(not set)</span>}
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          disabled={!st.canStore}
          onChange={(e) => setToken(e.target.value)}
          data-testid="jira-token"
        />
      </label>
      {!st.canStore && (
        <p className="error">
          The secret store is “{st.backend}”, which keeps secrets as plain text, so the token cannot be stored. Enable a keyring
          (KDE Wallet or GNOME Keyring), then restart the app.
        </p>
      )}
      {err && <p className="error">{err}</p>}
      {msg && <p className="hint" data-testid="jira-msg">{msg}</p>}
      <div className="f-actions">
        <button
          type="button"
          className="btn"
          data-testid="jira-save"
          onClick={async () => {
            if (!(await saveFields())) return;
            if (token) {
              const res = await window.anubis.jira.setToken(token);
              setToken('');
              if (!res.ok) return setErr(res.error);
            }
            apply(await window.anubis.jira.status());
            useUi.getState().bumpJira();
            setMsg('Saved.');
          }}
        >
          Save Jira settings
        </button>
        <button
          type="button"
          className="btn"
          data-testid="jira-test"
          onClick={async () => {
            setMsg('Testing…');
            const res = await window.anubis.jira.test();
            setMsg(res.ok ? `Connected as ${res.displayName} (${res.baseUrl}).` : res.error);
            if (res.ok) useUi.getState().bumpJira();
          }}
        >
          Test connection
        </button>
        {st.tokenConfigured && (
          <button
            type="button"
            className="btn danger"
            onClick={async () => {
              await window.anubis.jira.clearToken();
              apply(await window.anubis.jira.status());
              useUi.getState().bumpJira();
              setMsg('Token removed.');
            }}
          >
            Remove token
          </button>
        )}
      </div>
      <p className="hint">Secret store: {st.backend}. The app only reads Jira (GET, plus the search POST). A scoped token with read:jira-work and read:jira-user is enough.</p>
    </div>
  );
}
