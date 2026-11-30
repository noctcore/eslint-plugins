/**
 * check-build counts rule pages by their path under dist/. The paths it walks
 * use the platform's separator, so the count must not depend on it: on Windows
 * a pattern written with `/` matched nothing and every rule page went missing.
 */
import { describe, expect, test } from 'bun:test';
import { posix, win32 } from 'node:path';

import { distPath, isRulePage } from './dist-paths';

describe('dist paths', () => {
  test('a walked Windows path names the same site file as a POSIX one', () => {
    const windows = distPath('C:\\work\\repo\\site\\dist', 'C:\\work\\repo\\site\\dist\\rules\\security\\no-shell-interpolation\\index.html', win32);
    const unix = distPath('/work/repo/site/dist', '/work/repo/site/dist/rules/security/no-shell-interpolation/index.html', posix);
    expect(windows).toBe('rules/security/no-shell-interpolation/index.html');
    expect(unix).toBe(windows);
  });

  test('a drive letter in another case, a UNC share and a trailing separator do not change the name', () => {
    expect(distPath('c:\\work\\dist\\', 'C:\\work\\dist\\404.html', win32)).toBe('404.html');
    expect(distPath('\\\\server\\share\\dist', '\\\\server\\share\\dist\\_astro\\a.js', win32)).toBe('_astro/a.js');
    expect(distPath('/work/dist/', '/work/dist/bench/index.html', posix)).toBe('bench/index.html');
  });

  test('a rule page is rules/<short>/<rule>/index.html, on either platform', () => {
    const pages = [
      ['rules', 'security', 'no-shell-interpolation', 'index.html'],
      ['rules', 'prisma', 'no-raw-sql', 'index.html'],
    ];
    for (const path of [win32, posix]) {
      const dist = path === win32 ? 'D:\\site\\dist' : '/site/dist';
      expect(pages.map((parts) => isRulePage(distPath(dist, path.join(dist, ...parts), path)))).toEqual([true, true]);
    }
  });

  test('other pages are not rule pages', () => {
    const others = ['index.html', 'rules/index.html', 'rules/security/index.html', 'rules/security/x/y/index.html', 'packages/rules/security/x/index.html', 'rules/security/x/other.html'];
    expect(others.filter(isRulePage)).toEqual([]);
    // The raw Windows form is exactly what the old pattern was handed, and it is not a site path.
    expect(isRulePage('rules\\security\\x\\index.html')).toBe(false);
  });
});
