import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { contextValueMustBeMemoizedRule } from '../../src/rules/context-value-must-be-memoized';

const repeat = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

const linter = new Linter({ configType: 'flat' });
const lint = (code: string): void => {
  const config = [
    {
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { r: { rules: { checked: contextValueMustBeMemoizedRule } } },
      rules: { 'r/checked': 'error' },
    },
  ];
  expect(linter.verify(code, config as never)).toHaveLength(1);
};

// Every element asks whether what it renders came from outside, through the same variable.
describe('providers over content that came from outside', () => {
  it('stays near-linear in providers, elements and writes of one variable', () => {
    const file = (count: number): string => `function P({ children }) {
      let body = null;
      ${repeat(count, () => 'body = body || other;')}
      body = children;
      return <Ctx.Provider value={{ a: 1 }}>${repeat(count, () => '<div>{body}</div>')}</Ctx.Provider>;
    }`;
    expectLinearScaling(file(250), file(2000), lint);
  }, 60_000);

  it('stays near-linear in callbacks over one list and writes of it', () => {
    const file = (count: number): string => `function P({ children }) {
      let rows = [];
      ${repeat(count, () => 'rows = rows.concat(other);')}
      rows = Children.toArray(children);
      return <Ctx.Provider value={{ a: 1 }}>${repeat(count, () => '{rows.map((row) => <li>{row}</li>)}')}</Ctx.Provider>;
    }`;
    expectLinearScaling(file(250), file(2000), lint);
  }, 60_000);
});
