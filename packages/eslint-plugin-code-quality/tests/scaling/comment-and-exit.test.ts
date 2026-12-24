import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noHistoricalCommentsRule } from '../../src/rules/no-historical-comments';
import { noNarrationCommentsRule } from '../../src/rules/no-narration-comments';
import { noProcessExitRule } from '../../src/rules/no-process-exit';

/*
 * The comment rules read the lines and words around a match, and the exit rule walks up from each
 * exit. Many of them in one file, one comment or one chain must stay linear.
 */
describe('comment and exit rules over long input', () => {
  const linter = new Linter({ configType: 'flat' });
  const lint =
    (name: string, rule: unknown) =>
    (code: string): void => {
      const config = [
        { plugins: { q: { rules: { [name]: rule } } }, rules: { [`q/${name}`]: 'error' } },
      ];
      expect(linter.verify(code, config as never).filter((message) => message.fatal)).toHaveLength(0);
    };
  const repeat = (count: number, text: string, join = '\n'): string =>
    Array.from({ length: count }, () => text).join(join);

  it.each([
    ['a step told over many lines', (count: number) => `// now we go\n${repeat(count, '// and on')}`],
    ['many lines of one sentence that each open a step', (count: number) => repeat(count, '// now we go on')],
  ])('reads %s once', (_name, file) => {
    expectLinearScaling(file(500), file(4000), lint('narration', noNarrationCommentsRule));
  }, 60_000);

  it.each([
    ['positions', 'where it used to be, '],
    ['run-time states', 'it no longer applies, '],
    ['conditions', 'if it moved we no longer care, '],
  ])('reads one sentence with many %s once', (_name, phrase) => {
    const file = (count: number): string => `// ${repeat(count, phrase, '')}`;
    expectLinearScaling(file(500), file(4000), lint('historical', noHistoricalCommentsRule));
  }, 60_000);

  it.each([
    ['a position', 'where the ', 'used to be, '],
    ['a condition', 'if the ', 'we no longer care, '],
  ])('reads one sentence that names %s late once', (_name, cue, phrase) => {
    const file = (count: number): string =>
      `// ${repeat(count * 6, 'x ', '')}${cue}${repeat(count, phrase, '')}`;
    expectLinearScaling(file(500), file(4000), lint('historical', noHistoricalCommentsRule));
  }, 60_000);

  it('walks up a long chain of callbacks once', () => {
    const file = (count: number): string =>
      `export const a = 1;\nrun()${repeat(count, '.then(() => process.exit(0))', '\n')};`;
    expectLinearScaling(file(100), file(800), lint('exit', noProcessExitRule));
  }, 60_000);
});
