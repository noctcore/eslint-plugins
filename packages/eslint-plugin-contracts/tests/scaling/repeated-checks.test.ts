import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import tsParser from '@typescript-eslint/parser';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { fetchMustCheckOkRule } from '../../src/rules/fetch-must-check-ok';
import { moneyMustBeDecimalRule } from '../../src/rules/money-must-be-decimal';
import { noErrorStringifyRule } from '../../src/rules/no-error-stringify';
import { requireErrorCauseRule } from '../../src/rules/require-error-cause';

const linter = new Linter({ configType: 'flat' });
const config = [
  {
    languageOptions: { parser: tsParser },
    plugins: { c: { rules: { cause: requireErrorCauseRule, fetch: fetchMustCheckOkRule, money: moneyMustBeDecimalRule, stringify: noErrorStringifyRule } } },
    rules: { 'c/cause': 'error', 'c/fetch': 'error', 'c/money': 'error', 'c/stringify': 'error' },
  },
];

/** Parsed once, so each sample times the rules and not the parser. */
function parsed(code: string, reports: number): SourceCode {
  expect(linter.verify(code, config as never)).toHaveLength(reports);
  return linter.getSourceCode();
}

const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

describe('contracts: repeated checks of one block or object', () => {
  it('fetch-must-check-ok stays near-linear in success guards before one parse', () => {
    const code = (count: number): string =>
      `async function load() { const res = await fetch('/a'); ${lines(count, () => 'if (res.ok) return 1;')} use(await res.json()); }`;
    expectLinearScaling(parsed(code(250), 1), parsed(code(2000), 1), (sourceCode) => {
      linter.verify(sourceCode, config as never);
    });
  }, 60_000);

  it('money-must-be-decimal stays near-linear in bare totals times siblings', () => {
    const code = (count: number): string =>
      `z.object({ ${lines(count, (index) => `k${String(index)}: z.string(),`)} ${lines(count, () => 'total: z.number(),')} });`;
    expectLinearScaling(parsed(code(250), 0), parsed(code(2000), 0), (sourceCode) => {
      linter.verify(sourceCode, config as never);
    });
  }, 60_000);

  it('require-error-cause stays near-linear in throws times uses of the caught binding', () => {
    const code = (count: number): string =>
      `try { go(); } catch (err) { ${lines(count, () => 'use(err); if (x) throw new XError(err);')} }`;
    expectLinearScaling(parsed(code(1000), 0), parsed(code(8000), 0), (sourceCode) => {
      linter.verify(sourceCode, config as never);
    });
  }, 60_000);

  it('no-error-stringify stays near-linear in stringified errors after an exiting instanceof check', () => {
    const code = (count: number): string =>
      `function f(err) { ${lines(count, () => 'use();')} if (err instanceof Error) return; ${lines(count, () => 'use(`${err}`);')} }`;
    expectLinearScaling(parsed(code(1000), 0), parsed(code(8000), 0), (sourceCode) => {
      linter.verify(sourceCode, config as never);
    });
  }, 60_000);
});
