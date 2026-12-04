import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import plugin from '../../src/index';

function lint(code: string, banMode: boolean): string[] {
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(code, [
    {
      files: ['**/*.ts'],
      plugins: { 'noctcore-code-quality': plugin as never },
      rules: {
        'noctcore-code-quality/skipped-tests-need-tracking': 'error',
        'noctcore-code-quality/no-todo-comment': [
          'error',
          banMode ? { mode: 'ban' } : { mode: 'owner-and-expiry', now: '2026-12-04' },
        ],
      },
    },
  ], 'src/example.test.ts');
  return messages.map((m) => m.ruleId ?? 'parse-error');
}

describe('no-todo-comment next to skipped-tests-need-tracking', () => {
  it('ban mode: an issue URL marker satisfies both rules', () => {
    const code = "// https://example.com/org/repo/issues/12\nit.skip('later', () => {});\n";
    expect(lint(code, true)).toEqual([]);
  });

  it('ban mode: the TODO(@owner) marker the autofix inserts is reported by the ban', () => {
    const code = "// TODO(@alice): flaky\nit.skip('later', () => {});\n";
    expect(lint(code, true)).toEqual(['noctcore-code-quality/no-todo-comment']);
  });

  it('owner-and-expiry: the compact form satisfies both rules', () => {
    const code = "// TODO(@alice,2027-01-01): flaky\nit.skip('later', () => {});\n";
    expect(lint(code, false)).toEqual([]);
  });
});
