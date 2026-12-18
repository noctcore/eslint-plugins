import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { calendarMathViaSharedRule } from '../src/rules/calendar-math-via-shared';

/*
 * Each constant below is defined from the one before it, twice, so reading the last one's value
 * visits the chain twice per link unless a resolved constant is remembered. Every sample lints a
 * freshly built source, so nothing is warm from an earlier run.
 */
describe('calendar-math-via-shared: constants that read each other stay linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: { d: { rules: { 'calendar-math-via-shared': calendarMathViaSharedRule } } },
      rules: { 'd/calendar-math-via-shared': 'error' },
    },
  ];

  const source = (links: number): string => {
    const lines = ['const A0 = 1;'];
    for (let index = 1; index <= links; index += 1) {
      lines.push(`const A${String(index)} = A${String(index - 1)} * A${String(index - 1)};`);
    }
    lines.push(`export const total = A${String(links)} * 24 * 3600000;`);
    return lines.join('\n');
  };

  it('scales near-linearly with the depth of the constant chain', () => {
    expectLinearScaling(
      40,
      320,
      (links) => {
        expect(linter.verify(source(links), config as never)).toHaveLength(1);
      },
      { scale: 8 },
    );
  }, 60_000);
});
