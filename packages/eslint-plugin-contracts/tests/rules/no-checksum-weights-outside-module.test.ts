import { ruleTester } from '@noctcore/eslint-test-utils';

import { noChecksumWeightsOutsideModuleRule } from '../../src/rules/no-checksum-weights-outside-module';

const APP = 'src/features/signup/validate.ts';
const MODULE = 'src/shared/validators.ts';
const PESEL = '[1, 3, 7, 9, 1, 3, 7, 9, 1, 3]';

ruleTester.run('no-checksum-weights-outside-module', noChecksumWeightsOutsideModuleRule, {
  valid: [
    // The configured module may hold the vectors.
    {
      code: `export const PESEL_WEIGHTS = ${PESEL};`,
      filename: MODULE,
      options: [{ allowIn: ['**/shared/validators.ts'] }],
    },
    // Near misses: a different length, order or value.
    { code: 'const w = [1, 3, 7, 9, 1, 3, 7, 9, 1];', filename: APP },
    { code: 'const w = [1, 3, 7, 9, 1, 3, 7, 9, 3, 1];', filename: APP },
    { code: 'const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3, 1];', filename: APP },
    // A non-literal element or a spread never matches.
    { code: 'const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, three];', filename: APP },
    { code: 'const w = [...head, 3, 7, 9, 1, 3, 7, 9, 1, 3];', filename: APP },
    { code: 'const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, "3"];', filename: APP },
    { code: 'const w = [1, , 7, 9, 1, 3, 7, 9, 1, 3];', filename: APP },
    // Not an array literal.
    { code: 'const w = new Set([1, 3, 7]);', filename: APP },
    { code: 'const s = "1379137913";', filename: APP },
    // A custom list replaces the defaults.
    { code: `const w = ${PESEL};`, filename: APP, options: [{ vectors: [{ name: 'ISBN', weights: [1, 3] }] }] },
    // Tests are skipped by default.
    { code: `const w = ${PESEL};`, filename: 'src/shared/validators.test.ts' },
  ],
  invalid: [
    {
      code: `const w = ${PESEL};`,
      filename: APP,
      errors: [{ messageId: 'checksumWeights', data: { name: 'PESEL' } }],
    },
    {
      code: 'const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];',
      filename: APP,
      errors: [{ messageId: 'checksumWeights', data: { name: 'NIP' } }],
    },
    {
      code: 'const w = [8, 9, 2, 3, 4, 5, 6, 7];',
      filename: APP,
      errors: [{ messageId: 'checksumWeights', data: { name: 'REGON' } }],
    },
    {
      // Passed inline, as a TypeScript const assertion, and with a trailing comma.
      code: 'check(digits, [8, 9, 2, 3, 4, 5, 6, 7,] as const);',
      filename: APP,
      errors: [{ messageId: 'checksumWeights', data: { name: 'REGON' } }],
    },
    {
      // The allowlist is by file: the same vector elsewhere is reported.
      code: `export const PESEL_WEIGHTS = ${PESEL};`,
      filename: 'src/features/other/validators.ts',
      options: [{ allowIn: ['**/shared/validators.ts'] }],
      errors: [{ messageId: 'checksumWeights', data: { name: 'PESEL' } }],
    },
    {
      code: 'const w = [1, 3, 7];',
      filename: APP,
      options: [{ vectors: [{ name: 'ISBN-13 prefix', weights: [1, 3, 7] }] }],
      errors: [{ messageId: 'checksumWeights', data: { name: 'ISBN-13 prefix' } }],
    },
    {
      // A custom list replaces the defaults, so a test file is checked once `allowIn` is set.
      code: 'const w = [8, 9, 2, 3, 4, 5, 6, 7];',
      filename: 'src/shared/validators.test.ts',
      options: [{ allowIn: ['**/shared/validators.ts'] }],
      errors: [{ messageId: 'checksumWeights', data: { name: 'REGON' } }],
    },
  ],
});
