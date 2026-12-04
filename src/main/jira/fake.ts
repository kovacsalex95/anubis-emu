import { appendFileSync, readFileSync } from 'node:fs';
import type { TokenCrypto } from './service';

/**
 * A stand-in Jira for the e2e suite (decisions.md "Workspace items"): only an unpackaged build started with
 * `ANUBIS_FAKE_JIRA=<fixture.json>` uses it (src/main/index.ts), so tests never reach a real site or the user's
 * secret store. It answers the calls `JiraService` makes, from the fixture, and appends each search's JQL to
 * `<fixture>.log` so a test can check what was sent.
 *
 * The fixture: `{ "issues": [{ "key": "ABC-1", "summary": "…", "status": "To Do", "mine": true, "sprint": true }] }`.
 */
type FakeIssue = { key: string; summary: string; status?: string; mine?: boolean; sprint?: boolean; description?: string };

/** The token "store": no encryption, so no keyring entry is made. Never used by a packaged build. */
export const fakeCrypto: TokenCrypto = {
  backend: () => 'test-fake',
  isAvailable: () => Promise.resolve(true),
  encrypt: (plain) => Promise.resolve(Buffer.from(plain)),
  decrypt: (cipher) => Promise.resolve(cipher.toString()),
};

/** The words of a `text ~ "…"` clause, unescaped. */
function textWords(jql: string): string[] | null {
  const m = /text ~ "((?:[^"\\]|\\.)*)"/.exec(jql);
  if (!m) return null;
  return m[1]!.replace(/\\"/g, '"').toLowerCase().split(/\s+/).filter(Boolean);
}

export function fakeJiraFetch(fixture: string): typeof fetch {
  const load = (): FakeIssue[] => (JSON.parse(readFileSync(fixture, 'utf8')) as { issues: FakeIssue[] }).issues;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const asSearch = (i: FakeIssue) => ({
    key: i.key,
    fields: { summary: i.summary, status: { name: i.status ?? 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' }, issuetype: { name: 'Task' }, updated: '2026-12-01T10:00:00.000+0000' },
  });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname;
    if (path.endsWith('/rest/api/3/myself')) return json({ displayName: 'Alice', accountId: 'fake-account' });
    if (path.endsWith('/rest/api/3/search/jql')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { jql?: string; maxResults?: number };
      const jql = body.jql ?? '';
      appendFileSync(`${fixture}.log`, `${jql}\n`);
      let found = load();
      const words = textWords(jql);
      if (words) found = found.filter((i) => words.every((w) => `${i.key} ${i.summary}`.toLowerCase().includes(w)));
      else if (jql.includes('openSprints()')) found = found.filter((i) => i.sprint);
      if (jql.includes('assignee = currentUser()')) found = found.filter((i) => i.mine);
      else if (jql.includes('assignee != currentUser()')) found = found.filter((i) => !i.mine);
      return json({ issues: found.slice(0, body.maxResults ?? 50).map(asSearch), isLast: true });
    }
    const one = /\/rest\/api\/3\/issue\/([^/?]+)$/.exec(path);
    if (one) {
      const i = load().find((x) => x.key === one[1]);
      if (!i) return json({ errorMessages: ['Issue does not exist'] }, 404);
      const description = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: i.description ?? `About ${i.key}.` }] }] };
      return json({ key: i.key, fields: { summary: i.summary, description, status: { name: i.status ?? 'To Do' }, priority: { name: 'Medium' }, issuelinks: [] } });
    }
    return json({}, 404);
  }) as typeof fetch;
}
