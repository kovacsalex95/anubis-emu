import { useEffect, useState } from 'react';
import { SCOPED_TOKEN_SCOPES, SCOPED_TOKEN_URL, type JiraStatus } from '../../../shared/jira';
import { useUi } from '../ui';

/**
 * The token field sends the token to main once and is cleared; the page only ever
 * learns `tokenConfigured`. Storing is refused when safeStorage would keep it as plain text.
 * A scoped token through the gateway is the default; the cloud id is read from the site's tenant_info on Save when
 * the field is empty; a classic token keeps working with a deprecation note and "Switch to a scoped token".
 */
export function JiraSettings() {
  const [st, setSt] = useState<JiraStatus | null>(null);
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState<'site' | 'gateway'>('gateway');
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

  const cleanSite = () => site.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  /** Reads the cloud id into the field (stored with the next Save). */
  const discover = async (s: string): Promise<string | null> => {
    let res;
    try {
      res = await window.anubis.jira.discoverCloudId(s);
    } catch {
      res = { ok: false as const, error: 'Not saved: the site must look like your-site.atlassian.net.' };
    }
    if (!res.ok) {
      setErr(res.error);
      return null;
    }
    setCloudId(res.cloudId);
    return res.cloudId;
  };

  const saveFields = async (): Promise<boolean> => {
    setErr('');
    const s = cleanSite();
    if (!s) {
      setErr('Enter the Jira site, e.g. your-site.atlassian.net (the grey text is only an example).');
      return false;
    }
    let id = cloudId.trim().toLowerCase();
    if (mode === 'gateway' && !id) {
      const found = await discover(s);
      if (!found) return false;
      id = found;
    }
    try {
      apply(await window.anubis.jira.setSettings({ site: s, email: email.trim(), baseUrlMode: mode, cloudId: id }));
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
        <input
          value={site}
          placeholder="e.g. your-site.atlassian.net"
          onChange={(e) => {
            setSite(e.target.value);
            setCloudId(''); // another site has another cloud id: read it again on Save
          }}
          data-testid="jira-site"
        />
      </label>
      <label>
        Atlassian account email
        <input value={email} onChange={(e) => setEmail(e.target.value)} data-testid="jira-email" />
      </label>
      <label>
        Token kind
        <select value={mode} onChange={(e) => setMode(e.target.value as 'site' | 'gateway')} data-testid="jira-mode">
          <option value="gateway">Scoped token (recommended): through api.atlassian.com</option>
          <option value="site">Classic token (deprecated by Atlassian): through the site</option>
        </select>
      </label>
      {st.baseUrlMode === 'site' && (
        <div className="hint" data-testid="jira-deprecated">
          Atlassian is phasing out API tokens without scopes. Your classic token works for now.{' '}
          {mode === 'site' && (
            <button
              type="button"
              className="btn"
              data-testid="jira-switch"
              onClick={async () => {
                setErr('');
                setMode('gateway');
                const s = cleanSite();
                if (s && !cloudId) await discover(s);
                setMsg('Create a scoped token (link below), enter it in the token field, then Save and Test.');
              }}
            >
              Switch to a scoped token
            </button>
          )}
        </div>
      )}
      {mode === 'gateway' && (
        <>
          <p className="hint">
            Create the token with{' '}
            <a
              href={SCOPED_TOKEN_URL}
              onClick={(e) => {
                e.preventDefault();
                void window.anubis.openExternal(SCOPED_TOKEN_URL);
              }}
              data-testid="jira-create-token"
            >
              “Create API token with scopes”
            </a>
            : app Jira, scopes {SCOPED_TOKEN_SCOPES.join(' and ')}.
          </p>
          <label>
            Cloud id <span className="hint">(found from the site on Save; by hand: the “cloudId” in https://&lt;site&gt;/_edge/tenant_info)</span>
            <input value={cloudId} placeholder="found on Save" onChange={(e) => setCloudId(e.target.value)} data-testid="jira-cloudid" />
          </label>
        </>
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
      <p className="hint">Secret store: {st.backend}. The app only reads Jira (GET, plus the search POST).</p>
    </div>
  );
}
