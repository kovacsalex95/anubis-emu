import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl, secureWebPreferences } from '../../src/main/security';

describe('secureWebPreferences', () => {
  const prefs = secureWebPreferences('/x/preload.js');
  it.each([
    ['contextIsolation', true],
    ['nodeIntegration', false],
    ['nodeIntegrationInWorker', false],
    ['nodeIntegrationInSubFrames', false],
    ['sandbox', true],
    ['webSecurity', true],
    ['allowRunningInsecureContent', false],
    ['webviewTag', false],
    ['spellcheck', false],
    ['experimentalFeatures', false],
  ] as const)('%s is %s', (key, value) => {
    expect(prefs[key]).toBe(value);
  });
  it('uses the given preload', () => {
    expect(prefs.preload).toBe('/x/preload.js');
  });
});

describe('isSafeExternalUrl', () => {
  it.each(['https://your-site.atlassian.net/browse/PROJ-1', 'http://example.com/a?b=c'])('allows %s', (u) => {
    expect(isSafeExternalUrl(u)).toBe(true);
  });
  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'smb://host/share',
    'vscode://file/x',
    'not a url',
    '',
    'https://',
  ])('refuses %s', (u) => {
    expect(isSafeExternalUrl(u)).toBe(false);
  });
});
