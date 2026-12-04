import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';

const logged: unknown[] = [];
vi.mock('../../src/main/log', () => ({ log: (...a: unknown[]) => logged.push(a), errText: (e: unknown) => String(e) }));

import { adfToText } from '../../src/main/jira/adf';
import { JiraService, SPRINT_JQL, type TokenCrypto } from '../../src/main/jira/service';
import { JIRA_CHANNELS, registerJiraIpc } from '../../src/main/jira/ipc';
import { makeHandle, makeSenderCheck } from '../../src/main/ipc';
import { Store } from '../../src/main/store';

const TOKEN = 'ATATT3xFfGF0-secret-token-value_1234567890';
const CLOUD = '0b1c2d3e-1111-4222-8333-444455556666';

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

describe('ADF → text', () => {
  it('paragraphs, headings, lists, code, quotes, links', () => {
    const out = adfToText(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
        p(t('See '), t('the spec', [{ type: 'link', attrs: { href: 'https://x.example/spec' } }]), t('.')),
        { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two'))] }] },
        { type: 'orderedList', attrs: { order: 3 }, content: [{ type: 'listItem', content: [p(t('three'))] }] },
        { type: 'codeBlock', content: [t('npm test\nnpm run build')] },
        { type: 'blockquote', content: [p(t('quoted'))] },
        p(t('line'), { type: 'hardBreak' }, t('break'), t(' '), { type: 'mention', attrs: { text: '@Alice' } }),
      ),
    );
    expect(out).toBe(
      'Goal\n\nSee the spec <https://x.example/spec>.\n\n• one\n• two\n\n3. three\n\n    npm test\n    npm run build\n\n> quoted\n\nline\nbreak @Alice',
    );
  });
  it('markup typed into Jira stays text; non-http links are dropped', () => {
    const out = adfToText(
      doc(
        p(t('<script>alert(1)</script>')),
        p(t('<img src=x onerror=alert(1)>')),
        p(t('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
        { type: 'inlineCard', attrs: { url: 'javascript:alert(2)' } },
      ),
    );
    expect(out).toBe('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\nclick');
  });
  it('survives junk and deep nesting', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText({ type: 'doc', content: 'nope' })).toBe('');
    let n: Record<string, unknown> = t('deep');
    for (let i = 0; i < 5000; i++) n = { type: 'blockquote', content: [n] };
    expect(() => adfToText(doc(n))).not.toThrow();
  });
});

function setup(backend = 'kwallet6') {
  const dir = mkdtempSync(join(tmpdir(), 'anubis-jira-'));
  const file = join(dir, 'state.json');
  const store = new Store(file);
  const crypto: TokenCrypto = {
    backend: () => backend,
    isAvailable: async () => true,
    encrypt: async (s) => {
      if (backend === 'weak') throw new Error('weak');
      return Buffer.from(`enc:${[...s].reverse().join('')}`);
    },
    decrypt: async (b) => [...b.toString().slice(4)].reverse().join(''),
  };
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: () => Response = () => new Response(JSON.stringify({ issues: [] }), { status: 200 });
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return reply();
  }) as unknown as typeof fetch;
  let now = 1_000_000;
  const svc = new JiraService({ store, crypto, fetch: fetchFn, now: () => now });
  return {
    dir,
    file,
    store,
    svc,
    calls,
    setReply: (r: () => Response) => (reply = r),
    tick: (ms: number) => (now += ms),
  };
}

async function configured(backend?: string) {
  const s = setup(backend);
  await s.svc.setSettings({ site: 'your-site.atlassian.net', email: 'you@example.com', baseUrlMode: 'site' });
  expect(await s.svc.setToken(TOKEN)).toEqual({ ok: true });
  return s;
}

describe('token storage', () => {
  it.each(['basic_text', 'unknown'])('refuses to store with the %s backend', async (backend) => {
    const s = setup(backend);
    const res = await s.svc.setToken(TOKEN);
    expect(res.ok).toBe(false);
    expect(s.store.get().secrets.jiraToken).toBeUndefined();
    expect((await s.svc.status()).canStore).toBe(false);
  });
  it('refuses when the store gives no keyring key (Chromium v10)', async () => {
    const s = setup('weak');
    expect((await s.svc.setToken(TOKEN)).ok).toBe(false);
    expect(s.store.get().secrets.jiraToken).toBeUndefined();
  });
  it('stores ciphertext only: not in state.json, not in the log, not in status()', async () => {
    const s = await configured();
    s.store.flushNow();
    const disk = readFileSync(s.file, 'utf8');
    expect(disk).not.toContain(TOKEN);
    expect(JSON.parse(disk).secrets.jiraToken).toBeTruthy();
    expect(JSON.stringify(await s.svc.status())).not.toContain(TOKEN);
    expect((await s.svc.status()).tokenConfigured).toBe(true);
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
  });
  it('refuses junk as a token', async () => {
    const s = setup();
    expect((await s.svc.setToken('has spaces in it, not a token')).ok).toBe(false);
    expect((await s.svc.setToken('short')).ok).toBe(false);
  });
});

describe('client', () => {
  it('site mode: the sprint search, Basic auth in the header only', async () => {
    const s = await configured();
    s.setReply(
      () =>
        new Response(
          JSON.stringify({
            issues: [
              {
                key: 'PROJ-1',
                id: '1',
                fields: { summary: '<b>x</b>', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, issuetype: { name: 'Task' }, parent: { key: 'PROJ-9' }, updated: '2026-12-01', extra: 1 },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const res = await s.svc.mySprint(false);
    expect(res).toEqual({
      ok: true,
      fetchedAt: expect.any(Number),
      truncated: false,
      issues: [{ key: 'PROJ-1', summary: '<b>x</b>', status: 'In Progress', statusCategory: 'indeterminate', priority: 'High', type: 'Task', parent: 'PROJ-9', updated: '2026-12-01', url: 'https://your-site.atlassian.net/browse/PROJ-1' }],
    });
    const c = s.calls[0]!;
    expect(c.url).toBe('https://your-site.atlassian.net/rest/api/3/search/jql');
    expect(c.url).not.toContain(TOKEN);
    expect(c.init.method).toBe('POST');
    expect(JSON.parse(String(c.init.body)).jql).toBe(SPRINT_JQL);
    expect((c.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`you@example.com:${TOKEN}`).toString('base64')}`);
    expect(c.init.redirect).toBe('error');
    // cached for 5 minutes
    await s.svc.mySprint(false);
    expect(s.calls).toHaveLength(1);
    s.tick(5 * 60_000 + 1);
    await s.svc.mySprint(false);
    expect(s.calls).toHaveLength(2);
  });
  it('follows nextPageToken until the last page, and stops at 500 issues', async () => {
    const s = await configured();
    const page = (from: number, n: number, next: string | null) =>
      new Response(
        JSON.stringify({
          issues: Array.from({ length: n }, (_, i) => ({ key: `PROJ-${from + i}`, fields: { summary: 's' } })),
          ...(next ? { nextPageToken: next } : { isLast: true }),
        }),
        { status: 200 },
      );
    let n = 0;
    s.setReply(() => (n++ === 0 ? page(1, 100, 'tok-2') : page(101, 30, null)));
    const two = await s.svc.mySprint(true);
    expect(two).toMatchObject({ ok: true, truncated: false });
    expect(two.ok && two.issues).toHaveLength(130);
    expect(JSON.parse(String(s.calls[1]!.init.body)).nextPageToken).toBe('tok-2');

    let m = 0;
    s.setReply(() => page(m * 100 + 1, 100, `tok-${++m}`));
    const many = await s.svc.mySprint(true);
    expect(many).toMatchObject({ ok: true, truncated: true });
    expect(many.ok && many.issues).toHaveLength(500);
  });
  it('gateway mode uses api.atlassian.com/ex/jira/<cloudId>', async () => {
    const s = await configured();
    await s.svc.setSettings({ baseUrlMode: 'gateway', cloudId: CLOUD });
    s.setReply(() => new Response(JSON.stringify({ displayName: 'Jane Doe', accountId: 'a' }), { status: 200 }));
    expect(await s.svc.test()).toEqual({ ok: true, displayName: 'Jane Doe', baseUrl: `https://api.atlassian.com/ex/jira/${CLOUD}` });
    expect(s.calls[0]!.url).toBe(`https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/myself`);
  });
  it('401 → token rejected; 429 → waits as Retry-After says; errors never carry the token', async () => {
    const s = await configured();
    s.setReply(() => new Response('{"errorMessages":["' + TOKEN + '"]}', { status: 401 }));
    const r1 = await s.svc.mySprint(true);
    expect(r1).toMatchObject({ ok: false, kind: 'token-rejected' });
    s.setReply(() => new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
    expect(await s.svc.mySprint(true)).toMatchObject({ ok: false, kind: 'rate-limited' });
    const n = s.calls.length;
    expect(await s.svc.mySprint(true)).toMatchObject({ ok: false, kind: 'rate-limited' });
    expect(s.calls.length).toBe(n); // no call while waiting
    s.tick(31_000);
    s.setReply(() => {
      throw new Error(`boom ${TOKEN}`);
    });
    const r3 = await s.svc.mySprint(true);
    expect(r3).toMatchObject({ ok: false, kind: 'unavailable', error: 'Jira is unreachable.' });
    expect(JSON.stringify([r1, r3, logged])).not.toContain(TOKEN);
  });
  it('an issue: ADF description as text, links', async () => {
    const s = await configured();
    s.setReply(
      () =>
        new Response(
          JSON.stringify({
            key: 'PROJ-2',
            fields: {
              summary: 'S',
              description: doc(p(t('<script>alert(1)</script>'))),
              status: { name: 'To Do' },
              priority: null,
              issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'PROJ-3', fields: { summary: 'other' } } }],
            },
          }),
          { status: 200 },
        ),
    );
    const res = await s.svc.issue('PROJ-2');
    if (!res.ok) throw new Error(res.error);
    expect(res.issue.description).toBe('<script>alert(1)</script>');
    expect(res.issue.links).toEqual([{ relation: 'blocks', key: 'PROJ-3', summary: 'other' }]);
    expect(s.calls[0]!.url).toBe('https://your-site.atlassian.net/rest/api/3/issue/PROJ-2?fields=summary,description,status,priority,parent,issuelinks');
  });
  it('not configured says so without calling', async () => {
    const s = setup();
    expect(await s.svc.mySprint(false)).toMatchObject({ ok: false, kind: 'not-configured', error: expect.stringContaining('missing the cloud id, the email, the API token') });
    expect(s.calls).toHaveLength(0);
  });
});

describe('scoped token, gateway, cloud id', () => {
  it('base URL: a fresh profile is gateway; site mode is the site; gateway without a cloud id is not set up', async () => {
    const s = setup();
    expect((await s.svc.status()).baseUrlMode).toBe('gateway');
    await s.svc.setSettings({ site: 'your-site.atlassian.net', email: 'you@example.com' });
    expect(s.svc.baseUrl()).toBeNull();
    await s.svc.setSettings({ cloudId: CLOUD });
    expect(s.svc.baseUrl()).toBe(`https://api.atlassian.com/ex/jira/${CLOUD}`);
    await s.svc.setSettings({ baseUrlMode: 'site' });
    expect(s.svc.baseUrl()).toBe('https://your-site.atlassian.net');
    expect(s.svc.browseUrl('ABC-1')).toBe('https://your-site.atlassian.net/browse/ABC-1');
  });
  it('a stored classic (site) setting is kept by the schema default change', async () => {
    const s = await configured();
    expect((await s.svc.status()).baseUrlMode).toBe('site');
  });
  it('cloud id from tenant_info: no credentials sent, nothing stored', async () => {
    const s = await configured();
    s.setReply(() => new Response(JSON.stringify({ cloudId: CLOUD }), { status: 200 }));
    expect(await s.svc.discoverCloudId('your-site.atlassian.net')).toEqual({ ok: true, cloudId: CLOUD });
    const c = s.calls[0]!;
    expect(c.url).toBe('https://your-site.atlassian.net/_edge/tenant_info');
    expect(JSON.stringify(c.init.headers)).not.toContain('Authorization');
    expect(c.init.redirect).toBe('error');
    expect((await s.svc.status()).cloudId).toBe('');
  });
  it('tenant_info failing (404, junk, unreachable) asks for the cloud id by hand; a bad site makes no call', async () => {
    const s = setup();
    for (const r of [() => new Response('', { status: 404 }), () => new Response('{"cloudId":"nope"}', { status: 200 }), () => { throw new Error('down'); }]) {
      s.setReply(r);
      const res = await s.svc.discoverCloudId('your-site.atlassian.net');
      expect(res).toEqual({ ok: false, error: expect.stringContaining('https://your-site.atlassian.net/_edge/tenant_info') });
    }
    const n = s.calls.length;
    expect((await s.svc.discoverCloudId('evil.example.com')).ok).toBe(false);
    expect(s.calls.length).toBe(n);
  });
  it('an anonymous answer (200, no accountId) is a failure, in both modes', async () => {
    const s = await configured();
    s.setReply(() => new Response(JSON.stringify({ displayName: 'Anonymous' }), { status: 200 }));
    const site = await s.svc.test();
    expect(site).toMatchObject({ ok: false, kind: 'token-rejected', error: expect.stringContaining('anonymous') });
    expect(site.ok || site.error).toContain('only through the API gateway');
    await s.svc.setSettings({ baseUrlMode: 'gateway', cloudId: CLOUD });
    const gw = await s.svc.test();
    expect(gw).toMatchObject({ ok: false, kind: 'token-rejected', error: expect.stringContaining('read:jira-work') });
    s.setReply(() => new Response(JSON.stringify({ displayName: 'Jane Doe', accountId: 'account-1' }), { status: 200 }));
    expect(await s.svc.test()).toMatchObject({ ok: true, displayName: 'Jane Doe' });
  });
});

describe('search (the workspace picker)', () => {
  const issue = (key: string) => ({ key, fields: { summary: `about ${key}`, status: { name: 'To Do', statusCategory: { key: 'new' } } } });
  it('escapes the text into JQL and asks for the user\'s own issues first, then the rest, 20 in all', async () => {
    const s = await configured();
    let n = 0;
    s.setReply(() => {
      n++;
      const issues = n === 1 ? Array.from({ length: 3 }, (_, i) => issue(`ABC-${i + 1}`)) : [issue('ABC-3'), issue('ABC-9')];
      return new Response(JSON.stringify({ issues }), { status: 200 });
    });
    const res = await s.svc.search('login "bug" OR project = X');
    expect(res.ok && res.issues.map((i) => i.key)).toEqual(['ABC-1', 'ABC-2', 'ABC-3', 'ABC-9']);
    expect(s.calls).toHaveLength(2);
    const [a, b] = s.calls.map((c) => JSON.parse(String(c.init.body)) as { jql: string; maxResults: number });
    expect(c0(s.calls).url).toBe('https://your-site.atlassian.net/rest/api/3/search/jql');
    expect(a!.jql).toBe('text ~ "login \\"bug\\" OR project = X" AND assignee = currentUser() ORDER BY updated DESC');
    expect(a!.maxResults).toBe(20);
    expect(b!.jql).toBe('text ~ "login \\"bug\\" OR project = X" AND (assignee != currentUser() OR assignee is EMPTY) ORDER BY updated DESC');
    expect(b!.maxResults).toBe(17);
  });
  it('skips the second search when the first fills the list', async () => {
    const s = await configured();
    s.setReply(() => new Response(JSON.stringify({ issues: Array.from({ length: 25 }, (_, i) => issue(`ABC-${i + 1}`)) }), { status: 200 }));
    const res = await s.svc.search('anything');
    expect(res.ok && res.issues).toHaveLength(20);
    expect(s.calls).toHaveLength(1);
  });
  it('fetches a key or a link by key, with no search', async () => {
    const s = await configured();
    s.setReply(() => new Response(JSON.stringify({ key: 'ABC-123', fields: { summary: 'One issue', status: { name: 'Done' } } }), { status: 200 }));
    const res = await s.svc.search('https://your-site.atlassian.net/browse/abc-123');
    expect(res).toMatchObject({ ok: true, issues: [{ key: 'ABC-123', summary: 'One issue', status: 'Done' }] });
    expect(s.calls).toHaveLength(1);
    expect(c0(s.calls).url).toContain('/rest/api/3/issue/ABC-123?');
    expect(c0(s.calls).init.method).toBe('GET');
  });
  it('sends nothing for text with nothing to search', async () => {
    const s = await configured();
    expect(await s.svc.search('*** ()')).toEqual({ ok: true, issues: [] });
    expect(s.calls).toHaveLength(0);
  });
});

const c0 = (calls: { url: string; init: RequestInit }[]) => calls[0]!;

describe('IPC: no handler returns the token ', () => {
  it('calls every Jira channel; none answers with the token or its ciphertext', async () => {
    const s = await configured();
    s.setReply(() => new Response(JSON.stringify({ displayName: 'Jane Doe', accountId: 'a', issues: [], key: 'PROJ-1', fields: {}, cloudId: CLOUD }), { status: 200 }));
    const handlers = new Map<string, (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown>();
    const APP = 'file:///app/index.html';
    registerJiraIpc(makeHandle({ handle: (c, l) => handlers.set(c, l) }, makeSenderCheck((u) => u === APP)), s.svc);
    expect([...handlers.keys()].sort()).toEqual([...JIRA_CHANNELS].sort());
    const ev = { senderFrame: { url: APP, parent: null } } as unknown as IpcMainInvokeEvent;
    const args: Record<string, unknown[]> = {
      'jira:setSettings': [{ email: 'you@example.com' }],
      'jira:setToken': [TOKEN],
      'jira:mySprint': [true],
      'jira:issue': ['PROJ-1'],
      'jira:search': ['login bug'],
      'jira:discoverCloudId': ['your-site.atlassian.net'],
    };
    const cipher = s.store.get().secrets.jiraToken!;
    const answers: unknown[] = [];
    for (const ch of JIRA_CHANNELS) {
      if (ch === 'jira:clearToken') continue;
      answers.push(await handlers.get(ch)!(ev, ...(args[ch] ?? [])));
    }
    const all = JSON.stringify(answers);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(cipher);
    await handlers.get('jira:clearToken')!(ev);
    expect(s.store.get().secrets.jiraToken).toBeUndefined();
  });
});
