import { ruleTester } from '@noctcore/eslint-test-utils';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noPrReferenceCommentsRule } from '../../src/rules/no-pr-reference-comments';

describe('no-pr-reference-comments performance', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: {
        'noctcore-code-quality': { rules: { 'no-pr-reference-comments': noPrReferenceCommentsRule } },
      },
      rules: {
        'noctcore-code-quality/no-pr-reference-comments': ['error', { issueWords: true, commitHashes: true }],
      },
    },
  ];

  it.each([
    ['commit ', 30_000, 120_000],
    ['we fix it ', 20_000, 80_000],
    ['fixed in the release notes, ', 8_000, 32_000],
  ])('commitHashes and issueWords scale linearly (%s)', (chunk, smallCount, largeCount) => {
    const small = `/* ${chunk.repeat(smallCount)} */`;
    const large = `/* ${chunk.repeat(largeCount)} */`;
    linter.verify(small, config);
    linter.verify(large, config);

    let smallMin = Infinity;
    let largeMin = Infinity;
    for (let round = 0; round < 5; round += 1) {
      const s0 = performance.now();
      linter.verify(small, config);
      smallMin = Math.min(smallMin, performance.now() - s0);

      const l0 = performance.now();
      linter.verify(large, config);
      largeMin = Math.min(largeMin, performance.now() - l0);
    }

    expect(largeMin).toBeLessThan(Math.max(smallMin * 10, 80));
  });
});

ruleTester.run('no-pr-reference-comments', noPrReferenceCommentsRule, {
  valid: [
    { code: '// Trust-proxy depth for single-host Traefik.' },
    { code: '// See the expressjs proxies guide for the rationale.' },
    { code: 'const channel = "#general";' },
    // A hex colour, a percentage and a one-digit step are prose.
    { code: '// fallback colour is #000 at 50%' },
    { code: '// step #2 of the wizard' },
    { code: '// opacity #40% on hover' },
    // Tracker keys are only matched when configured.
    { code: '// see ABC-123' },
    { code: '// encode as UTF-8', options: [{ trackerPatterns: ['(?:ABC|OPS)-\\d+'] }] },
    // The wider matching is off by default.
    { code: '// see issue 282' },
    { code: '// issues 272 and 214' },
    { code: '// fixed in `abc1234`' },
    { code: '// fixed in abc1234' },
    { code: '// see issue 282', options: [{ commitHashes: true }] },
    { code: '// fixed in abc1234', options: [{ issueWords: true }] },
    // issueWords: a verb and a count, another project's tracker, no number.
    { code: '// the queue issues 10 retries', options: [{ issueWords: true }] },
    { code: '// issues 10', options: [{ issueWords: true }] },
    { code: '// see acme/widgets issue 282', options: [{ issueWords: true }] },
    { code: '// acme/widgets issues 272 and 214', options: [{ issueWords: true }] },
    { code: '// an issue with the parser', options: [{ issueWords: true }] },
    { code: '// issue numbers are assigned by the tracker', options: [{ issueWords: true }] },
    { code: '// issue 12x', options: [{ issueWords: true }] },
    // issueWords: a verb and a count, a pair of words that is not a repo slug.
    { code: '// this issues 10 or 20 requests', options: [{ issueWords: true }] },
    { code: '// it issues 10 and 20 requests', options: [{ issueWords: true }] },
    // commitHashes: colours, UUID fragments, conventional prefix, bare fix, no digit.
    { code: '// fixed overlay #1a2b3c4d colour', options: [{ commitHashes: true }] },
    { code: '// fixed id 550e8400-e29b-41d4', options: [{ commitHashes: true }] },
    { code: '// fixed 550e8400-e29b-41d4-a716', options: [{ commitHashes: true }] },
    { code: '// fix: use cafe123 cache', options: [{ commitHashes: true }] },
    { code: '// fix cafe123 cache', options: [{ commitHashes: true }] },
    { code: '// fixed deadbeef then 12345678', options: [{ commitHashes: true }] },
    // commitHashes: dates, plain numbers, words, no keyword, too short or long.
    { code: '// fixed on 13052026', options: [{ commitHashes: true }] },
    { code: '// commit 1234567', options: [{ commitHashes: true }] },
    { code: '// fix deadbeef for good', options: [{ commitHashes: true }] },
    { code: '// 9f86d08 is a short hash', options: [{ commitHashes: true }] },
    { code: '// fixed in abc123', options: [{ commitHashes: true }] },
    { code: '// fixed in abc1234567890', options: [{ commitHashes: true }] },
    { code: '// fix: the lookup of the very long value abc1234', options: [{ commitHashes: true }] },
    { code: '// date 13052026 stays', options: [{ issueWords: true, commitHashes: true }] },
  ],
  invalid: [
    {
      code: '// See https://github.com/noctcore/eslint-plugins/pull/42 for context.',
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// fixes #123',
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// workaround (#88)',
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// see ABC-123',
      options: [{ trackerPatterns: ['(?:ABC|OPS)-\\d+'] }],
      errors: [{ messageId: 'prReferenceComment', data: { label: 'tracker reference', snippet: 'ABC-123' } }],
    },
    // issueWords
    {
      code: '// see issue 282',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment', data: { label: 'issue number', snippet: 'issue 282' } }],
    },
    {
      code: '// Issue 282 was the cause',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// issues 272 and 214',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment', data: { label: 'issue number', snippet: 'issues 272 and 214' } }],
    },
    {
      code: '// issues 272, 214',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '/* a\n   workaround for issue 5 */',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    // commitHashes
    {
      code: '// fixed in `abc1234`',
      options: [{ commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment', data: { label: 'commit hash', snippet: 'abc1234' } }],
    },
    {
      code: '// commit 9f86d081884c',
      options: [{ commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// Fixed in 3fa9c21 last week',
      options: [{ commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    // A bare fix needs the backticks.
    {
      code: '// fix `3fa9c21` stays',
      options: [{ commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    // Every candidate in the window is scanned, not only the first.
    {
      code: '// fixed deadbeef then abc1234',
      options: [{ commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment', data: { label: 'commit hash', snippet: 'abc1234' } }],
    },
    // A path is not a repo slug.
    { code: '// src/utils.ts issue 4', options: [{ issueWords: true }], errors: [{ messageId: 'prReferenceComment' }] },
    { code: '// lib/index issue 5', options: [{ issueWords: true }], errors: [{ messageId: 'prReferenceComment' }] },
    { code: '// a/b/c issue 5', options: [{ issueWords: true }], errors: [{ messageId: 'prReferenceComment' }] },
    // A git-describe dirty suffix is still a hash.
    { code: '// fixed abc1234-dirty', options: [{ commitHashes: true }], errors: [{ messageId: 'prReferenceComment', data: { label: 'commit hash', snippet: 'abc1234' } }] },
    // A slash pair of common words is not a repo slug.
    {
      code: '// client/server issue 12',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// and/or issue 12',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// see issue #12',
      options: [{ issueWords: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
    {
      code: '// issue 282 fixed in abc1234',
      options: [{ issueWords: true, commitHashes: true }],
      errors: [{ messageId: 'prReferenceComment' }],
    },
  ],
});
