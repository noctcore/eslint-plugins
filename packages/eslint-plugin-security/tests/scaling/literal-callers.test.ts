import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import type { TSESLint } from '@typescript-eslint/utils';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noShellInterpolationRule } from '../../src/rules/no-shell-interpolation';

/*
 * A parameter is read from every call of its helper, so a helper with many
 * commands and many callers must not read the callers once per command, nor
 * search a long block for the statement before each call.
 */
const linter = new Linter({ configType: 'flat' });
const reports = (code: string): number => {
  const plugin = { rules: { shell: noShellInterpolationRule as unknown as TSESLint.AnyRuleModule } };
  const messages = linter.verify(code, [{ plugins: { s: plugin }, rules: { 's/shell': 'error' } }] as never);
  expect(messages.filter((message) => message.fatal === true)).toEqual([]);
  return messages.length;
};
const lines = (count: number, line: string): string => Array.from({ length: count }, () => line).join('\n');
const file = (commands: number, callers: string): string =>
  `import { execSync } from 'node:child_process';
function log(author) {\n${lines(commands, 'execSync(`git log --author ${author}`);')}\n}
function go(name) {\n${callers}\n}`;

const SHAPES: Record<string, (size: number) => string> = {
  'many commands and many calls': (size) => file(size, lines(size, "log('ann');")),
  'many calls of a name set just before': (size) => file(1, lines(size * 4, "name = 'ann'; log(name);")),
};

describe.each(Object.entries(SHAPES))('no-shell-interpolation: %s', (_name, build) => {
  it('stays silent, and near-linear in their number', () => {
    expect(reports(build(50))).toBe(0);
    expectLinearScaling(build(200), build(1600), (code) => {
      reports(code);
    }, { scale: 8 });
  }, 60_000);
});
