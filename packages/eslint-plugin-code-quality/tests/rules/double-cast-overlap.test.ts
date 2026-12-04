import { Linter } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';

import plugin from '../../src/index';

function lint(code: string, filename: string, doubleOptions: object = {}): string[] {
  const linter = new Linter({ configType: 'flat' });
  return linter
    .verify(
      code,
      [
        {
          files: ['**/*.{ts,tsx}'],
          languageOptions: { parser: tsParser },
          plugins: { 'noctcore-code-quality': plugin as never },
          rules: {
            'noctcore-code-quality/no-double-assertion': ['error', doubleOptions],
            'noctcore-code-quality/typed-mock-over-double-cast': 'error',
          },
        },
      ],
      filename,
    )
    .map((message) => message.ruleId ?? 'parse-error');
}

const MOCK_OBJECT = 'export const m = { a: vi.fn() } as unknown as S;';

describe('no-double-assertion next to typed-mock-over-double-cast', () => {
  it.each([
    'src/__mocks__/api.ts',
    'test/helpers/mocks.ts',
    'tests/setup.ts',
    'vitest.setup.ts',
    'src/a.stories.tsx',
    'src/testing/fakes.ts',
    'src/helpers.ts',
    'src/foo.test.ts',
  ])('reports a mock object cast once, by typed-mock, in %s', (filename) => {
    expect(lint(MOCK_OBJECT, filename)).toEqual(['noctcore-code-quality/typed-mock-over-double-cast']);
  });

  it('still reports the mock object once when allowIn exempts nothing', () => {
    expect(lint(MOCK_OBJECT, 'src/foo.test.ts', { allowIn: ['**/nothing/**'] })).toEqual([
      'noctcore-code-quality/typed-mock-over-double-cast',
    ]);
  });

  it('a plain double cast in production code is only this rule', () => {
    expect(lint('export const v = x as unknown as S;', 'src/helpers.ts')).toEqual([
      'noctcore-code-quality/no-double-assertion',
    ]);
  });
});
