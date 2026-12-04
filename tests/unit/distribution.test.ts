import { describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DistributionError, overlayAllowed, prepareDistribution, readDistributionFile, resolveDistribution, stageDistribution } from '../../scripts/distribution';
import { DIST } from '../../src/main/distribution';
import { APP_DIR_NAME, xdgAppDirs } from '../../src/main/host/types';
import { installConfig } from '../../src/main/providers/metaInstall';
import { ProviderHost } from '../../src/main/providers/host';
import { Store, freshState, loadState } from '../../src/main/store';
import type { PtyManager } from '../../src/main/pty';
import {
  DEFAULT_DISTRIBUTION,
  DistributionFileSchema,
  applySettingsPreset,
  bundledProviderName,
  expandHome,
  presetRoots,
} from '../../src/shared/distribution';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

const ROOT = resolve(__dirname, '../..');
const EXAMPLE = join(ROOT, 'examples', 'distribution');

function tmp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'anubis-dist-')));
}

/** A copy of the example distribution, changed by `edit`. */
function exampleCopy(edit: (j: Record<string, unknown>) => void = () => {}): string {
  const d = join(tmp(), 'dist');
  cpSync(EXAMPLE, d, { recursive: true });
  const j = JSON.parse(readFileSync(join(d, 'distribution.json'), 'utf8')) as Record<string, unknown>;
  edit(j);
  writeFileSync(join(d, 'distribution.json'), JSON.stringify(j));
  return d;
}

describe('no distribution', () => {
  it('is the app as it is: its name, data folders and title', () => {
    expect(DIST).toEqual(DEFAULT_DISTRIBUTION);
    expect(APP_DIR_NAME).toBe('anubis-emu');
    expect(xdgAppDirs('/h/x', {})).toEqual({ data: '/h/x/.local/share/anubis-emu', state: '/h/x/.local/state/anubis-emu' });
    expect(DIST.title).toBe('Anubis');
  });
  it('an unset or empty ANUBIS_DISTRIBUTION stages nothing and removes an earlier stage', () => {
    const app = tmp();
    mkdirSync(join(app, 'out', 'distribution'), { recursive: true });
    expect(prepareDistribution({}, app)).toBeNull();
    expect(existsSync(join(app, 'out', 'distribution'))).toBe(false);
    expect(prepareDistribution({ ANUBIS_DISTRIBUTION: '  ' }, app)).toBeNull();
  });
  it('a stored profile keeps every value when there is no preset', () => {
    const raw = { version: 1, settings: { workspaceRoots: ['/a'] } };
    expect(applySettingsPreset(raw, {}, [])).toEqual(raw);
  });
});

describe('distribution.json', () => {
  it('the example parses', () => {
    const f = readDistributionFile(EXAMPLE);
    expect(f.name).toBe('example-dev');
    expect(f.providers).toEqual(['providers/hello']);
  });
  it.each([
    [{ name: 'Example Dev' }, 'name'],
    [{ name: 'x' }, 'name'],
    [{ name: 'ok-name', helpUrl: 'http://example.com' }, 'helpUrl'],
    [{ name: 'ok-name', icon: 'icon.svg' }, 'icon'],
    [{ name: 'ok-name', icon: '../icon.png' }, 'icon'],
    [{ name: 'ok-name', providers: ['/abs/p'] }, 'providers'],
    [{ name: 'ok-name', settings: { workspaceRoots: ['dev'] } }, 'settings'],
    [{ name: 'ok-name', settings: { jiraSite: 'https://x.atlassian.net' } }, 'settings'],
    [{ name: 'ok-name', settings: { defaultPermissionMode: 'bypassPermissions' } }, 'settings'],
    [{ name: 'ok-name', title: 'a\nb' }, 'title'],
    [{ name: 'ok-name', extra: 1 }, ''],
  ])('refuses %j', (raw, field) => {
    const p = DistributionFileSchema.safeParse(raw);
    expect(p.success).toBe(false);
    if (!p.success && field) expect(String(p.error.issues[0]?.path[0])).toBe(field);
  });
  it('a missing field keeps the app’s own value', () => {
    const r = resolveDistribution({ name: 'only-name' }, []);
    expect(r).toMatchObject({ name: 'only-name', title: 'Anubis', appId: 'local.only-name', about: '', helpUrl: '', settings: {}, providers: [], metaStaged: false });
  });
  it('bundled provider names are valid folder names', () => {
    expect(bundledProviderName('providers/hello')).toBe('hello');
    expect(bundledProviderName('Team Tools')).toBe('team-tools');
    expect(bundledProviderName('9')).toBe('provider-x');
  });
});

describe('staging', () => {
  it('stages the icon, the bundled providers and the META template with the overlay', () => {
    const stage = join(tmp(), 'stage');
    const r = stageDistribution(EXAMPLE, ROOT, stage);
    expect(r).toMatchObject({ name: 'example-dev', title: 'Example Dev', providers: ['hello'], metaStaged: true });
    expect(existsSync(join(stage, 'icon.png'))).toBe(true);
    expect(existsSync(join(stage, 'providers', 'hello', 'anubis-provider.json'))).toBe(true);
    expect(readFileSync(join(stage, 'meta', 'template', 'config.example.toml'), 'utf8')).toBe(readFileSync(join(EXAMPLE, 'meta', 'config.example.toml'), 'utf8'));
    // the rest of the template is the app's own
    expect(readFileSync(join(stage, 'meta', 'template', 'CLAUDE.md'), 'utf8')).toBe(readFileSync(join(ROOT, 'providers', 'meta', 'template', 'CLAUDE.md'), 'utf8'));
    expect(JSON.parse(readFileSync(join(stage, 'resolved.json'), 'utf8'))).toMatchObject({ name: 'example-dev', icon: true });
  });
  it('an overlay may only replace code paths, never data or the version', () => {
    const code = ['CLAUDE.md', '.claude/skills/', 'scripts/', 'config.example.toml', '.meta-version'];
    expect(overlayAllowed('CLAUDE.md', code)).toBe(true);
    expect(overlayAllowed('.claude/skills/report/SKILL.md', code)).toBe(true);
    expect(overlayAllowed('config.toml', code)).toBe(false);
    expect(overlayAllowed('projects/ABC-1/project.toml', code)).toBe(false);
    expect(overlayAllowed('.meta-version', code)).toBe(false);
    const d = exampleCopy();
    mkdirSync(join(d, 'meta', 'projects'), { recursive: true });
    writeFileSync(join(d, 'meta', 'projects', 'x.md'), 'x');
    expect(() => stageDistribution(d, ROOT, join(tmp(), 's'))).toThrow(/only replace the template's code paths/);
  });
  it('refuses a missing provider manifest, a missing folder and an icon that is not a square PNG, and leaves no stage', () => {
    const d1 = exampleCopy((j) => (j.providers = ['meta']));
    const s1 = join(tmp(), 's');
    expect(() => stageDistribution(d1, ROOT, s1)).toThrow(/has no anubis-provider.json/);
    expect(existsSync(s1)).toBe(false);
    expect(() => stageDistribution(exampleCopy((j) => (j.providers = ['nope'])), ROOT, join(tmp(), 's'))).toThrow(/does not exist/);
    const d3 = exampleCopy();
    writeFileSync(join(d3, 'icon.png'), 'not a png');
    expect(() => stageDistribution(d3, ROOT, join(tmp(), 's'))).toThrow(DistributionError);
    expect(() => stageDistribution(tmp(), ROOT, join(tmp(), 's'))).toThrow(/no distribution.json/);
  });
});

describe('settings preset', () => {
  const preset = { workspaceRoots: ['~/dev', '/missing'], jiraSite: 'your-site.atlassian.net', autoEnter: false, defaultPermissionMode: 'plan' as const };
  it('expands ~ and keeps only folders that exist', () => {
    expect(expandHome('~/dev', '/h/x/')).toBe('/h/x/dev');
    expect(expandHome('~', '/h/x')).toBe('/h/x');
    expect(presetRoots(preset, '/h/x', (p) => p === '/h/x/dev')).toEqual(['/h/x/dev']);
  });
  it('fills a fresh profile', () => {
    const s = freshState((raw) => applySettingsPreset(raw, preset, ['/h/x/dev'])).settings;
    expect(s.workspaceRoots).toEqual(['/h/x/dev']);
    expect(s.jira.site).toBe('your-site.atlassian.net');
    expect(s.autoEnter).toBe(false);
    expect(s.defaultPermissionMode).toBe('plan');
  });
  it('stored values always win, even an empty list or an empty site', () => {
    const file = join(tmp(), 'state.json');
    writeFileSync(file, JSON.stringify({ version: 1, settings: { workspaceRoots: [], autoEnter: true, jira: { site: '' } } }));
    const s = loadState(file, (raw) => applySettingsPreset(raw, preset, ['/h/x/dev'])).settings;
    expect(s.workspaceRoots).toEqual([]);
    expect(s.autoEnter).toBe(true);
    expect(s.jira.site).toBe('');
    expect(s.defaultPermissionMode).toBe('plan');
  });
  it('an old profile’s devRoot counts as stored work folders', () => {
    const s = freshState(() => applySettingsPreset({ version: 1, settings: { devRoot: '/old/dev' } }, preset, ['/h/x/dev'])).settings;
    expect(s.workspaceRoots).toEqual(['/old/dev']);
  });
});

describe('META install in a distribution with its own data folder', () => {
  const example = readFileSync(join(ROOT, 'providers', 'meta', 'template', 'config.example.toml'), 'utf8');
  const input = { roots: ['/a/dev'], jiraSite: '', capacity: 4 };
  it('writes events_dir when given, and nothing new without it', () => {
    expect(installConfig(example, input)).not.toMatch(/^events_dir/m);
    expect(installConfig(example, input, '/h/x/.local/state/team-dev/events')).toMatch(/^events_dir = "\/h\/x\/\.local\/state\/team-dev\/events"$/m);
    expect(installConfig('[me]\njira_site = ""\n[capacity]\nmax_active_projects = 4\n[paths]\nworkspace_roots = []\n', input, '/e')).toMatch(/\[paths\]\nevents_dir = "\/e"\n/);
  });
});

describe('bundled providers', () => {
  function setup() {
    const dir = tmp();
    const prov = join(dir, 'hello');
    cpSync(join(EXAMPLE, 'providers', 'hello'), prov, { recursive: true });
    const store = new Store(join(dir, 'state.json'));
    const host = new ProviderHost({ store, ptys: {} as unknown as PtyManager, statusOf: () => undefined, launch: async () => ({ ok: true, sessionId: 'x' }) });
    return { dir, prov, store, host };
  }
  it('are listed trusted, not active, and cannot be removed', () => {
    const { prov, host } = setup();
    host.syncBundled([prov]);
    const [p] = host.list();
    expect(p).toMatchObject({ name: 'Hello', state: 'ok', active: false, bundled: true });
    expect(host.remove(p!.id)).toEqual({ ok: false, error: 'this provider ships with the app and cannot be removed' });
    expect(host.setActive(p!.id)).toEqual({ ok: true });
  });
  it('are hashed again when the build ships changed files, and listed once', () => {
    const { prov, host } = setup();
    host.syncBundled([prov]);
    writeFileSync(join(prov, 'scripts', 'provider.py'), '# changed\n', { flag: 'a' });
    expect(host.list()[0]!.state).toBe('paused');
    host.syncBundled([prov]);
    expect(host.list()).toHaveLength(1);
    expect(host.list()[0]!.state).toBe('ok');
  });
  it('an unreadable bundled folder is skipped', () => {
    const { dir, host } = setup();
    host.syncBundled([join(dir, 'nope')]);
    expect(host.list()).toEqual([]);
  });
});
