import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { createNoEmDashRule } from '../../src/rules/no-em-dash';
import { createFakeCtx } from '../test-utils/createFakeCtx';
import { createFixture as createDisk } from '../test-utils/diskFixture';

const EM = '\u2014';
const EN = '\u2013';

/** A ctx whose `git ls-files -s -z` lists every file the map holds (mode 100644 unless given). */
function trackedCtx(files: Record<string, string>, modes: Record<string, string> = {}) {
  return createFakeCtx({
    files,
    exec: () => ({
      code: 0,
      stdout: `${Object.keys(files).map((f) => `${modes[f] ?? '100644'} 0123abc 0\t${f}\0`).join('')}`,
      stderr: '',
    }),
  });
}

describe('no-em-dash', () => {
  test('reports an em dash and an en dash with file, line, column and the character', () => {
    const rule = createNoEmDashRule();
    const violations = rule.run?.(trackedCtx({ 'notes.md': `hello ${EM} there\nrange ${EN} here\n` })) ?? [];
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({ rule: 'no-em-dash', file: 'notes.md', line: 1, column: 7 });
    expect(violations[0]?.message).toBe('1:7: em dash (U+2014)');
    expect(violations[1]?.message).toBe('2:7: en dash (U+2013)');
  });

  test('passes a unicode escape, an ASCII hyphen range and a clean file', () => {
    const rule = createNoEmDashRule();
    const files = { 'clean.md': 'A range is 10-20.\n', 'escape.ts': "const dash = '\\u2014';\n" };
    expect(rule.run?.(trackedCtx(files))).toEqual([]);
  });

  test('skips a path matched by an exclusion glob, and reads a sibling it does not match', () => {
    const rule = createNoEmDashRule({
      exclusions: {
        'reports/**': 'Dated reports, history not the current tree.',
        'pnpm-lock.yaml': 'Lockfile, never hand-edited.',
      },
    });
    const files = {
      'reports/2026-01-01.md': `kept ${EM} on purpose\n`,
      'pnpm-lock.yaml': `x ${EN} y\n`,
      'reports-new/note.md': `fresh ${EM} note\n`,
    };
    const violations = rule.run?.(trackedCtx(files)) ?? [];
    expect(violations.map((v) => v.file)).toEqual(['reports-new/note.md']);
  });

  test('skips a submodule and a symlink, and reports (not crashes on) an entry that cannot be read', () => {
    const rule = createNoEmDashRule();
    const files = { vendor: `${EM}`, link: `${EM}`, 'a.md': `x ${EM}\n` };
    const violations = rule.run?.(trackedCtx(files, { vendor: '160000', link: '120000' })) ?? [];
    expect(violations.map((v) => v.file)).toEqual(['a.md']);

    const throwing = createFakeCtx({
      files: { 'a.md': 'ok' },
      exec: () => ({ code: 0, stdout: '100644 0123abc 0\tdir\u0000100644 0123abc 0\ta.md\u0000', stderr: '' }),
    });
    const original = throwing.read.bind(throwing);
    const reported = rule.run?.({ ...throwing, read: (rel) => { if (rel === 'dir') throw new Error('EISDIR'); return original(rel); } }) ?? [];
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ file: 'dir' });
    expect(reported[0]?.message).toContain('Could not read this tracked file');
  });

  test('on a real tree a gitlink and a symlink to a directory are skipped', () => {
    const fixture = createDisk({ 'a.md': `x ${EM}\n`, 'real/inner.md': 'clean\n' });
    symlinkSync(join(fixture.root, 'real'), join(fixture.root, 'linkdir'));
    const ctx = fixture.context();
    const listing = ['100644 0123abc 0\ta.md', '120000 0123abc 0\tlinkdir', '160000 0123abc 0\tsub'].map((e) => `${e}\u0000`).join('');
    const violations = createNoEmDashRule().run?.({ ...ctx, exec: () => ({ code: 0, stdout: listing, stderr: '' }) }) ?? [];
    expect(violations.map((v) => v.file)).toEqual(['a.md']);
  });

  test('skips a binary file (a NUL byte near the start)', () => {
    const rule = createNoEmDashRule();
    expect(rule.run?.(trackedCtx({ 'image.bin': `\u0000${EM}` }))).toEqual([]);
  });

  test('fails closed when git cannot list tracked files, or lists none', () => {
    const rule = createNoEmDashRule();
    const failed = rule.run?.(createFakeCtx({ exec: () => ({ code: 128, stdout: '', stderr: 'not a git repository' }) })) ?? [];
    expect(failed).toHaveLength(1);
    expect(failed[0]?.message).toContain('Could not list tracked files');
    const empty = rule.run?.(createFakeCtx({ exec: () => ({ code: 0, stdout: '', stderr: '' }) })) ?? [];
    expect(empty[0]?.message).toContain('no tracked file');
  });

  test('takes the id so two instances can run', () => {
    const rule = createNoEmDashRule({ id: 'no-dash-in-docs' });
    const violations = rule.run?.(trackedCtx({ 'a.md': EM })) ?? [];
    expect(rule.id).toBe('no-dash-in-docs');
    expect(violations[0]?.rule).toBe('no-dash-in-docs');
  });
});
