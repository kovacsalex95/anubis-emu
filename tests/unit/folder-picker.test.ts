import { describe, expect, it } from 'vitest';
import { pickerOptions } from '../../src/shared/folderPicker';

// decisions.md "New shells start with a folder picker".
describe('the folder picker options', () => {
  const home = '/home/you';
  it('lists the source folder first, then the workspace folders, then home', () => {
    expect(pickerOptions({ source: '/home/you/dev/app/src', dirs: ['/home/you/dev/a', '/home/you/dev/b'], home })).toEqual([
      { kind: 'source', path: '/home/you/dev/app/src' },
      { kind: 'dir', path: '/home/you/dev/a' },
      { kind: 'dir', path: '/home/you/dev/b' },
      { kind: 'home', path: '/home/you' },
    ]);
  });
  it('lists a folder once, in its first place', () => {
    expect(pickerOptions({ source: '/home/you/dev/a/', dirs: ['/home/you/dev/a', '/home/you', '/home/you/dev/b', '/home/you/dev/b'], home })).toEqual([
      { kind: 'source', path: '/home/you/dev/a' },
      { kind: 'dir', path: '/home/you' },
      { kind: 'dir', path: '/home/you/dev/b' },
    ]);
    expect(pickerOptions({ source: home, dirs: [], home })).toEqual([{ kind: 'source', path: home }]);
  });
  it('with no source (a new tab with nothing focused), the first workspace folder comes first; with none, home', () => {
    expect(pickerOptions({ source: null, dirs: ['/home/you/dev/a'], home }).map((o) => o.kind)).toEqual(['dir', 'home']);
    expect(pickerOptions({ dirs: [], home })).toEqual([{ kind: 'home', path: home }]);
  });
  it('drops what is not an absolute path, and keeps / as it is', () => {
    expect(pickerOptions({ source: 'relative', dirs: ['', '/'], home })).toEqual([
      { kind: 'dir', path: '/' },
      { kind: 'home', path: home },
    ]);
  });
});
