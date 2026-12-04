import { z } from 'zod';
import {
  CLOUD_ID_RE,
  ISSUE_KEY_RE,
  SITE_RE,
  TokenSchema,
  type CloudIdResult,
  type JiraDetail,
  type JiraFail,
  type JiraIssueResult,
  type JiraIssueRow,
  type JiraSearchResult,
  type JiraSettingsPatch,
  type JiraSprint,
  type JiraStatus,
  type JiraTestResult,
  type SetTokenResult,
} from '../../shared/jira';
import { log } from '../log';
import type { Store } from '../store';
import { adfToText } from './adf';
import { MAX_SEARCH_RESULTS, parseJiraRef, searchJqls } from '../../shared/workspaceItems';

/** safeStorage, behind an interface (tests use a fake). */
export type TokenCrypto = {
  backend(): string;
  isAvailable(): Promise<boolean>;
  /** Must throw when the result would not be protected by the OS secret store. */
  encrypt(plain: string): Promise<Buffer>;
  decrypt(cipher: Buffer): Promise<string>;
};

/** On Linux these backends mean "stored as plain text", so the token is refused. */
const UNSAFE_BACKENDS = new Set(['basic_text', 'unknown']);
const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 20_000;
export const SPRINT_JQL = 'assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done ORDER BY Rank';
const SPRINT_FIELDS = ['summary', 'status', 'priority', 'issuetype', 'parent', 'updated'];
const PAGE_SIZE = 100;
/** The sprint list stops here; the view says so (`truncated`). */
export const MAX_SPRINT_ISSUES = 500;
const ISSUE_FIELDS = 'summary,description,status,priority,parent,issuelinks';

const T = (max: number) => z.string().transform((s) => (s.length > max ? `${s.slice(0, max)}…` : s));
const Named = z.object({ name: T(80) }).strip();
const StatusSchema = z.object({ name: T(80), statusCategory: z.object({ key: T(40) }).strip().nullish() }).strip();
const ParentSchema = z.object({ key: z.string().regex(ISSUE_KEY_RE) }).strip();

/** `accountId` is optional so an anonymous answer parses and is then refused. */
const MyselfSchema = z.object({ displayName: T(120).default(''), accountId: z.string().min(1).max(200).optional() }).strip();
const TenantInfoSchema = z.object({ cloudId: z.string().regex(CLOUD_ID_RE) }).strip();
const SearchSchema = z
  .object({
    issues: z
      .array(
        z
          .object({
            key: z.string().regex(ISSUE_KEY_RE),
            fields: z
              .object({
                summary: T(300).default(''),
                status: StatusSchema.nullish(),
                priority: Named.nullish(),
                issuetype: Named.nullish(),
                parent: ParentSchema.nullish(),
                updated: T(40).nullish(),
              })
              .strip(),
          })
          .strip(),
      )
      .max(1000),
    /** The enhanced search pages by token; a reply without one is the last page. */
    nextPageToken: z.string().max(4096).nullish(),
    isLast: z.boolean().nullish(),
  })
  .strip();
type SearchIssue = z.infer<typeof SearchSchema>['issues'][number];
const LinkedSchema = z.object({ key: z.string().regex(ISSUE_KEY_RE), fields: z.object({ summary: T(300).default('') }).strip().nullish() }).strip();
const IssueSchema = z
  .object({
    key: z.string().regex(ISSUE_KEY_RE),
    fields: z
      .object({
        summary: T(300).default(''),
        description: z.unknown().optional(),
        status: StatusSchema.nullish(),
        priority: Named.nullish(),
        parent: ParentSchema.nullish(),
        issuelinks: z
          .array(
            z
              .object({
                type: z.object({ inward: T(80).nullish(), outward: T(80).nullish() }).strip().nullish(),
                inwardIssue: LinkedSchema.nullish(),
                outwardIssue: LinkedSchema.nullish(),
              })
              .strip(),
          )
          .max(200)
          .nullish(),
      })
      .strip(),
  })
  .strip();

type Deps = {
  store: Store;
  crypto: TokenCrypto;
  fetch?: typeof fetch;
  now?: () => number;
};

class JiraError extends Error {
  constructor(readonly fail: JiraFail) {
    super(fail.error);
  }
}

function fail(kind: JiraFail['kind'], error: string): JiraFail {
  return { ok: false, kind, error };
}

/**
 * Read-only Jira over REST v3, from main. The token lives in state.json only as safeStorage
 * ciphertext; it is decrypted for each request, sent only in the Authorization header, and never
 * returned, logged or put in an error or a URL.
 */
export class JiraService {
  private sprint: { at: number; value: JiraSprint } | null = null;
  private issues = new Map<string, { at: number; value: JiraIssueResult }>();
  private retryAt = 0;

  constructor(private readonly deps: Deps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private settings() {
    return this.deps.store.get().settings.jira;
  }

  private async canStore(): Promise<boolean> {
    return !UNSAFE_BACKENDS.has(this.deps.crypto.backend()) && (await this.deps.crypto.isAvailable());
  }

  async status(): Promise<JiraStatus> {
    const s = this.settings();
    return {
      site: s.site,
      email: s.email,
      baseUrlMode: s.baseUrlMode,
      cloudId: s.cloudId,
      tokenConfigured: !!this.deps.store.get().secrets.jiraToken,
      backend: this.deps.crypto.backend(),
      canStore: await this.canStore(),
    };
  }

  private invalidate(): void {
    this.sprint = null;
    this.issues.clear();
    this.retryAt = 0;
  }

  setSettings(patch: JiraSettingsPatch): Promise<JiraStatus> {
    this.deps.store.update((st) => ({ ...st, settings: { ...st.settings, jira: { ...st.settings.jira, ...patch } } }));
    if (Object.keys(patch).some((k) => k !== 'hidden')) this.invalidate();
    return this.status();
  }

  async setToken(raw: unknown): Promise<SetTokenResult> {
    if (!(await this.canStore())) {
      return { ok: false, error: `Not stored: the secret store is "${this.deps.crypto.backend()}", which keeps secrets as plain text. Enable a keyring (KDE Wallet or GNOME Keyring) and restart the app.` };
    }
    const parsed = TokenSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: 'That does not look like an API token.' };
    let cipher: string;
    try {
      cipher = (await this.deps.crypto.encrypt(parsed.data)).toString('base64');
    } catch {
      return { ok: false, error: 'Not stored: the secret store did not protect the token (no keyring key). Check the keyring (KDE Wallet or GNOME Keyring), then restart the app.' };
    }
    this.deps.store.update((st) => ({ ...st, secrets: { ...st.secrets, jiraToken: cipher } }), { flush: true });
    this.invalidate();
    log('info', 'jira token stored');
    return { ok: true };
  }

  clearToken(): void {
    this.deps.store.update((st) => ({ ...st, secrets: {} }), { flush: true });
    this.invalidate();
    log('info', 'jira token removed');
  }

  baseUrl(): string | null {
    const s = this.settings();
    if (s.baseUrlMode === 'gateway') return s.cloudId ? `https://api.atlassian.com/ex/jira/${s.cloudId}` : null;
    return s.site ? `https://${s.site}` : null;
  }

  browseUrl(key: string): string {
    const site = this.settings().site;
    return site ? `https://${site}/browse/${key}` : '';
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const s = this.settings();
    const base = this.baseUrl();
    const cipher = this.deps.store.get().secrets.jiraToken;
    if (!base || !s.email || !cipher) {
      const missing = [
        !base && (s.baseUrlMode === 'gateway' ? 'the cloud id' : 'the site'),
        !s.email && 'the email',
        !cipher && 'the API token',
      ].filter(Boolean);
      throw new JiraError(fail('not-configured', `Jira is not set up (missing ${missing.join(', ')}): open Settings → Jira.`));
    }
    if (this.now() < this.retryAt) {
      throw new JiraError(fail('rate-limited', `Jira asked to wait; retrying after ${new Date(this.retryAt).toLocaleTimeString()}.`));
    }
    let token: string;
    try {
      token = await this.deps.crypto.decrypt(Buffer.from(cipher, 'base64'));
    } catch {
      throw new JiraError(fail('token-rejected', 'The stored token cannot be decrypted (secret store changed?): enter it again in Settings.'));
    }
    const headers: Record<string, string> = {
      Authorization: `Basic ${Buffer.from(`${s.email}:${token}`).toString('base64')}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(base + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      log('warn', 'jira unreachable', { path: path.split('?')[0] ?? '' });
      throw new JiraError(fail('unavailable', 'Jira is unreachable.'));
    }
    log('info', 'jira call', { method, path: path.split('?')[0] ?? '', status: res.status });
    if (res.status === 401 || res.status === 403) {
      throw new JiraError(fail('token-rejected', `Token rejected (HTTP ${res.status}): check the email, token and base URL in Settings.`));
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      this.retryAt = this.now() + (Number.isFinite(after) && after > 0 ? Math.min(after, 3600) : 60) * 1000;
      throw new JiraError(fail('rate-limited', `Jira asked to wait; retrying after ${new Date(this.retryAt).toLocaleTimeString()}.`));
    }
    if (!res.ok) throw new JiraError(fail('unavailable', `Jira answered HTTP ${res.status}.`));
    try {
      return await res.json();
    } catch {
      throw new JiraError(fail('unavailable', 'Jira sent something that is not JSON.'));
    }
  }

  private async guard<R>(run: () => Promise<R>): Promise<R | JiraFail> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof JiraError) return err.fail;
      return fail('unavailable', 'source unavailable');
    }
  }

  /** Test connection: `GET /rest/api/3/myself`. */
  test(): Promise<JiraTestResult> {
    return this.guard(async () => {
      const p = MyselfSchema.safeParse(await this.call('GET', '/rest/api/3/myself'));
      if (!p.success) throw new JiraError(fail('unavailable', 'source unavailable (unexpected answer)'));
      // A token Jira did not accept can still get a 200 as the anonymous user: no accountId is a failure.
      if (!p.data.accountId) {
        const hint =
          this.settings().baseUrlMode === 'site'
            ? 'A scoped token works only through the API gateway: choose "Scoped token" above.'
            : 'Check the email, the token and its scopes (read:jira-work, read:jira-user).';
        throw new JiraError(fail('token-rejected', `Jira answered as an anonymous user, so the token was not accepted. ${hint}`));
      }
      return { ok: true as const, displayName: p.data.displayName, baseUrl: this.baseUrl() ?? '' };
    });
  }

  /**
   * `https://<site>/_edge/tenant_info` is public and answers `{"cloudId": "…"}`. No credentials go with it. On any
   * failure the page asks for the id by hand.
   */
  async discoverCloudId(site: string): Promise<CloudIdResult> {
    const byHand = `Could not read the cloud id of ${site}. Open https://${site}/_edge/tenant_info in your browser and copy the "cloudId" value into the Cloud id field.`;
    if (!SITE_RE.test(site)) return { ok: false, error: 'Enter the Jira site first, e.g. your-site.atlassian.net.' };
    try {
      const res = await (this.deps.fetch ?? fetch)(`https://${site}/_edge/tenant_info`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      log('info', 'jira tenant_info', { status: res.status });
      if (!res.ok) return { ok: false, error: byHand };
      const p = TenantInfoSchema.safeParse(await res.json());
      return p.success ? { ok: true, cloudId: p.data.cloudId } : { ok: false, error: byHand };
    } catch {
      log('warn', 'jira tenant_info unreachable');
      return { ok: false, error: byHand };
    }
  }

  private row(i: SearchIssue): JiraIssueRow {
    return {
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status?.name ?? '',
      statusCategory: i.fields.status?.statusCategory?.key ?? '',
      priority: i.fields.priority?.name ?? '',
      type: i.fields.issuetype?.name ?? '',
      parent: i.fields.parent?.key ?? null,
      updated: i.fields.updated ?? '',
      url: this.browseUrl(i.key),
    };
  }

  /** One page of an enhanced search (`POST /rest/api/3/search/jql`), at most `max` issues. */
  private async searchPage(jql: string, max: number): Promise<SearchIssue[]> {
    const p = SearchSchema.safeParse(await this.call('POST', '/rest/api/3/search/jql', { jql, fields: SPRINT_FIELDS, maxResults: max }));
    if (!p.success) throw new JiraError(fail('unavailable', 'source unavailable (unexpected answer)'));
    return p.data.issues.slice(0, max);
  }

  /**
   * The workspace picker's search (decisions.md "Workspace items"). A key or a link is fetched by key; any other text
   * is a text search, escaped into JQL (`searchJqls`), the user's own issues first, at most 20 in all. Not cached:
   * it runs when the person asks.
   */
  async search(text: string): Promise<JiraSearchResult> {
    const key = parseJiraRef(text);
    if (key) {
      const one = await this.issue(key);
      if (!one.ok) return one;
      const i = one.issue;
      return { ok: true, issues: [{ key: i.key, summary: i.summary, status: i.status, statusCategory: '', priority: i.priority, type: '', parent: i.parent, updated: '', url: i.url }] };
    }
    const q = searchJqls(text);
    if (!q) return { ok: true, issues: [] };
    return this.guard(async (): Promise<JiraSearchResult> => {
      const mine = await this.searchPage(q.mine, MAX_SEARCH_RESULTS);
      const others = mine.length < MAX_SEARCH_RESULTS ? await this.searchPage(q.others, MAX_SEARCH_RESULTS - mine.length) : [];
      const seen = new Set<string>();
      const issues = [...mine, ...others].filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true))).map((i) => this.row(i));
      return { ok: true, issues };
    });
  }

  async mySprint(force: boolean): Promise<JiraSprint> {
    if (!force && this.sprint && this.now() - this.sprint.at < CACHE_MS) return this.sprint.value;
    const value = await this.guard(async (): Promise<JiraSprint> => {
      const found: SearchIssue[] = [];
      let token: string | null = null;
      let truncated = false;
      for (;;) {
        const raw = await this.call('POST', '/rest/api/3/search/jql', {
          jql: SPRINT_JQL,
          fields: SPRINT_FIELDS,
          maxResults: PAGE_SIZE,
          ...(token ? { nextPageToken: token } : {}),
        });
        const p = SearchSchema.safeParse(raw);
        if (!p.success) throw new JiraError(fail('unavailable', 'source unavailable (unexpected answer)'));
        found.push(...p.data.issues);
        token = p.data.isLast === true ? null : (p.data.nextPageToken ?? null);
        if (!token) break;
        if (found.length >= MAX_SPRINT_ISSUES) {
          truncated = true;
          break;
        }
      }
      if (found.length > MAX_SPRINT_ISSUES) truncated = true;
      const issues = found.slice(0, MAX_SPRINT_ISSUES).map((i) => this.row(i));
      return { ok: true, fetchedAt: this.now(), issues, truncated };
    });
    if (value.ok || value.kind !== 'rate-limited') this.sprint = { at: this.now(), value };
    return value;
  }

  async issue(key: string): Promise<JiraIssueResult> {
    if (!ISSUE_KEY_RE.test(key)) return fail('unavailable', 'not an issue key');
    const hit = this.issues.get(key);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.value;
    const value = await this.guard(async (): Promise<JiraIssueResult> => {
      const raw = await this.call('GET', `/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`);
      const p = IssueSchema.safeParse(raw);
      if (!p.success) throw new JiraError(fail('unavailable', 'source unavailable (unexpected answer)'));
      const f = p.data.fields;
      const issue: JiraDetail = {
        key: p.data.key,
        summary: f.summary,
        status: f.status?.name ?? '',
        priority: f.priority?.name ?? '',
        parent: f.parent?.key ?? null,
        description: adfToText(f.description),
        links: (f.issuelinks ?? []).flatMap((l) => {
          const other = l.outwardIssue ?? l.inwardIssue;
          if (!other) return [];
          const relation = (l.outwardIssue ? l.type?.outward : l.type?.inward) ?? 'relates to';
          return [{ relation, key: other.key, summary: other.fields?.summary ?? '' }];
        }),
        url: this.browseUrl(p.data.key),
      };
      return { ok: true, issue };
    });
    if (value.ok) this.issues.set(key, { at: this.now(), value });
    return value;
  }
}
