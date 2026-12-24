import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import * as parser from '@typescript-eslint/parser';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { forwardAbortSignalRule } from '../../src/rules/forward-abort-signal';

/*
 * Where the function awaits is collected once, and a local function that checks the signal is
 * followed to its calls once, however many checks reach it. The files are parsed ahead, so the
 * samples time the rule and not the parser.
 */
describe('forward-abort-signal: signal checks stay linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ languageOptions: { parser }, plugins: { a: { rules: { signal: forwardAbortSignalRule } } }, rules: { 'a/signal': 'error' } }];
  const parsed = (code: string): SourceCode => {
    expect(linter.verify(code, config as never).map((message) => message.ruleId)).toEqual(['a/signal']);
    return linter.getSourceCode();
  };
  const run = (sourceCode: SourceCode): void => {
    linter.verify(sourceCode, config as never);
  };
  const repeat = (count: number, line: (index: number) => string): string =>
    Array.from({ length: count }, (_, index) => line(index)).join('\n');

  it('scales near-linearly when many checks come before the first await', () => {
    const file = (count: number): SourceCode =>
      parsed(`async function run(signal: AbortSignal) {\n${repeat(count, () => 'if (signal.aborted) return;')}\nawait work();\n}`);
    expectLinearScaling(file(500), file(4000), run);
  }, 60_000);

  it('scales near-linearly when one local check is called many times', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `async function run(signal: AbortSignal) {\nconst stopped = () => {\n${repeat(count, () => 'if (signal.aborted) return true;')}\n};\n${repeat(count, () => 'stopped();')}\nawait work();\n}`,
      );
    expectLinearScaling(file(500), file(4000), run);
  }, 60_000);

  // Followed as a list of calls: one stack frame per helper would overflow here.
  it('scales near-linearly when the check sits behind a long chain of local functions', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `async function run(signal: AbortSignal) {\nconst h0 = () => signal.aborted;\n${repeat(count, (i) => `const h${i + 1} = () => h${i}();`)}\nif (h${count}()) return;\nawait work();\n}`,
      );
    expectLinearScaling(file(2000), file(16_000), run);
  }, 60_000);

  // `last` is never read, so the function reports after every other property was settled.
  it('scales near-linearly when an object parameter has many signal properties', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `async function run(o: { ${repeat(count, (i) => `s${i}: AbortSignal;`)} last: AbortSignal; }) {\n${repeat(count, (i) => `o.s${i}.throwIfAborted();`)}\nawait work();\n${repeat(count, (i) => `o.s${i}.throwIfAborted();`)}\n}`,
      );
    expectLinearScaling(file(250), file(2000), run);
  }, 60_000);
});
