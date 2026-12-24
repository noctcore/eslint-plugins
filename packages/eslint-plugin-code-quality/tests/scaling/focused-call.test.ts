import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noFocusedTestsRule } from '../../src/rules/no-focused-tests';

/* Whether a `fit` is the file's own takes every reference of the variable, and every call asks. */
describe('focused call names over long input', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    { plugins: { q: { rules: { focused: noFocusedTestsRule } } }, rules: { 'q/focused': 'error' } },
  ];

  it('reads the references of one variable once', () => {
    const file = (count: number): string => `const fit = make();\n${'fit();\n'.repeat(count)}`;
    expectLinearScaling(file(4000), file(32_000), (code) => {
      expect(linter.verify(code, config as never)).toHaveLength(0);
    });
  }, 60_000);
});
