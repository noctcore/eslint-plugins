import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noDirectProcessEnvRule } from '../../src/rules/no-direct-process-env';

const linter = new Linter({ configType: 'flat' });
const config = [
  {
    plugins: { c: { rules: { env: noDirectProcessEnvRule } } },
    rules: { 'c/env': 'error' },
  },
];

/** Parsed once, so each sample times the rule and not the parser. */
function parsed(code: string): SourceCode {
  expect(linter.verify(code, config as never)).toHaveLength(0);
  return linter.getSourceCode();
}

function lintsClean(sourceCode: SourceCode): void {
  expect(linter.verify(sourceCode, config as never)).toHaveLength(0);
}

const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

describe('no-direct-process-env: repeated shapes', () => {
  it('stays near-linear in calls times uses of the parameter they reach', () => {
    const code = (count: number): string =>
      `function find(env) { ${lines(count, () => 'use(env.HOME);')} }\n${lines(count, () => 'find(process.env);')}`;
    expectLinearScaling(parsed(code(250)), parsed(code(2000)), lintsClean);
  }, 60_000);

  it('stays near-linear in tested keys times deleted keys', () => {
    const code = (count: number): string => {
      const test = Array.from({ length: count }, (_, index) => `process.env.K${String(index)}`).join(' || ');
      return `if (${test}) {\n${lines(count, (index) => `delete process.env.K${String(index)};`)}\n}`;
    };
    expectLinearScaling(parsed(code(250)), parsed(code(2000)), lintsClean);
  }, 60_000);
});
