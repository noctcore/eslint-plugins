import { describe, expect, test } from 'bun:test';

import { createNoEmDashRule } from '../../src/rules/no-em-dash';
import { createFakeCtx } from '../test-utils/createFakeCtx';

const EM = '\u2014';
const EN = '\u2013';

/** A ctx whose `git ls-files -z` lists every file the map holds. */
function trackedCtx(files: Record<string, string>) {
  return createFakeCtx({
    files,
    exec: () => ({ code: 0, stdout: `${Object.keys(files).join('\0')}\0`, stderr: '' }),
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
