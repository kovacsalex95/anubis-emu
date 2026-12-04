import { z } from 'zod';

/** `your-site.atlassian.net`: a bare Atlassian Cloud host name, no scheme, no path. */
export const SITE_RE = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;
export const CLOUD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const EMAIL_RE = /^[^\s@]{1,100}@[^\s@]{1,100}\.[^\s@]{1,30}$/;
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,15}-[0-9]{1,9}$/;

/** What the page may change (the token has its own one-way call). Empty strings clear a field. */
export const JiraSettingsPatchSchema = z
  .object({
    site: z.union([z.literal(''), z.string().regex(SITE_RE)]),
    email: z.union([z.literal(''), z.string().regex(EMAIL_RE)]),
    baseUrlMode: z.enum(['site', 'gateway']),
    cloudId: z.union([z.literal(''), z.string().regex(CLOUD_ID_RE)]),
    /** Keys hidden in the Jira view. Changing only this does not refetch the sprint. */
    hidden: z.array(z.string().regex(ISSUE_KEY_RE)).max(500),
  })
  .partial()
  .strict();
export type JiraSettingsPatch = z.infer<typeof JiraSettingsPatchSchema>;

/** An API token: printable ASCII, no spaces. Atlassian's are ~190 characters. */
export const TokenSchema = z.string().regex(/^[\x21-\x7e]{16,2000}$/);

/** The page only ever learns whether a token is stored. */
export type JiraStatus = {
  site: string;
  email: string;
  baseUrlMode: 'site' | 'gateway';
  cloudId: string;
  tokenConfigured: boolean;
  /** safeStorage's backend on Linux (e.g. `kwallet6`); `basic_text` / `unknown` → storing is refused. */
  backend: string;
  canStore: boolean;
};

export type JiraIssueRow = {
  key: string;
  summary: string;
  status: string;
  statusCategory: string;
  priority: string;
  type: string;
  parent: string | null;
  updated: string;
  url: string;
};

export type JiraDetail = {
  key: string;
  summary: string;
  status: string;
  priority: string;
  parent: string | null;
  /** ADF converted to plain text in main; shown as a text node. */
  description: string;
  links: { relation: string; key: string; summary: string }[];
  url: string;
};

export type JiraErrorKind = 'not-configured' | 'token-rejected' | 'rate-limited' | 'unavailable';
export type JiraFail = { ok: false; kind: JiraErrorKind; error: string };
/** `truncated`: the sprint has more issues than the app lists (it stops at 500). */
export type JiraSprint = { ok: true; fetchedAt: number; issues: JiraIssueRow[]; truncated: boolean } | JiraFail;
/** The workspace picker's search: at most 20 issues, the user's own first. */
export type JiraSearchResult = { ok: true; issues: JiraIssueRow[] } | JiraFail;
export type JiraIssueResult = { ok: true; issue: JiraDetail } | JiraFail;
export type JiraTestResult = { ok: true; displayName: string; baseUrl: string } | JiraFail;
export type SetTokenResult = { ok: true } | { ok: false; error: string };
/** The cloud id read from `https://<site>/_edge/tenant_info` (public, no auth). Not stored here. */
export type CloudIdResult = { ok: true; cloudId: string } | { ok: false; error: string };
/** Where a scoped token is created ("Create API token with scopes"), and the scopes Anubis needs. */
export const SCOPED_TOKEN_URL = 'https://id.atlassian.com/manage-profile/security/api-tokens';
export const SCOPED_TOKEN_SCOPES = ['read:jira-work', 'read:jira-user'] as const;
