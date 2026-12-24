import { ruleTester } from '@noctcore/eslint-test-utils';

import { noHistoricalCommentsRule } from '../../src/rules/no-historical-comments';

ruleTester.run('no-historical-comments', noHistoricalCommentsRule, {
  valid: [
    // What is deprecated and still there is a present status.
    { code: '// @deprecated: kept for backwards compatibility, use the new table.\nconst a = 1;' },
    { code: '// The flag is deprecated but kept for backward compat.\nconst a = 1;' },
    { code: '// Resolve trace context, preferring the active span.' },
    { code: '// The pool size caps concurrent DB connections.' },
    // JSDoc blocks are exempt (they document current behavior).
    { code: '/**\n * We used to stringify here, but no longer.\n */\nconst x = 1;' },
    { code: 'const now = Date.now();' },
    // "no longer" describing runtime state, and "historical" as a domain word.
    { code: '// Once closed, the socket is no longer writable.' },
    { code: '// Historical exchange rates are cached for a day.' },
    { code: '// The old filter no longer applies.' },
    { code: '// A scheduled timer no longer happens once the pointer returns.' },
    { code: '// We free the records when they are no longer needed.' },
    { code: '// If the input changed, we no longer need this result.' },
    { code: '// The selection moved, in which case we no longer care about the diff.' },
    { code: '// Once every row is read the buffer is no longer needed.' },
    { code: '// Once a minute has passed, we no longer need the lock.' },
    { code: '// The timer fires. Once an entry expires, it is no longer needed.' },
    { code: '// Leave a marker where the removed row used to be.' },
    { code: '// Draw the copies where the selected items used to be, then move them.' },
    { code: '/* The list was resized.\n * The tooltip sits where the button used to be */' },
  ],
  invalid: [
    {
      code: '// The old shape is kept for compat. The other one is deprecated.\nconst a = 1;',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// We used to read this deprecated field.\nconst a = 1;',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// We used to read process.env directly here.',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// Before the fix this collapsed to {}.',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// Kept for backwards compatibility with the old client.',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '/* This no longer applies after the rewrite. */',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// We no longer retry here.',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// The cache flag is no longer needed.',
      errors: [{ messageId: 'historicalComment' }],
    },
    {
      code: '// Historically this ran on every request.',
      errors: [{ messageId: 'historicalComment' }],
    },
    ...[
      '// XML output is no longer supported, so JSON is returned.',
      '// This no longer applies since the refactor.',
      '// The total used to be read from the cache.',
      '// This used to throw on an empty list.',
      '// We used to read the env directly here.',
      '// Once we upgraded, we no longer need the polyfill.',
      // A named code change counts in every form.
      '// This no longer applies after we rewrote the parser.',
      '// This no longer applies after rewriting the parser.',
      '// This check no longer applies after migrating to Prisma.',
      '// This check no longer applies since the auth migrations.',
      '// This workaround no longer works after upgrading to webpack 5.',
      '// This no longer happens since the recent refactors.',
      '// This no longer applies after redesigning the page.',
      '// Once we migrate, we no longer need this shim.',
      // "once" as an adverb and a keyword used as a name are not conditions.
      '// The shim was once required for IE11 and is no longer needed.',
      '// The shim was once used by the old client, we no longer ship it.',
      '// The shim was once the default and is no longer needed.',
      '// The `if` guard is no longer needed.',
      '// The if check around this call is no longer needed.',
      '// The `when` option is no longer needed.',
      // A condition in another list item or paragraph is another sentence.
      '/* - returns null if the row is missing\n * - the lock is no longer needed */',
      '/* Skips the cache when the flag is set\n *\n * The lock is no longer needed */',
      // "where" as a name, or before a comparison with the past, is not a position.
      '// The where clause is not as slow as it used to be.',
      '// This is where the rows are merged, faster than it used to be.',
      '/* This is where the rows are merged\n *\n * Faster than it used to be */',
      // The cue belongs to another sentence, or comes after the phrase.
      '// Retry if the socket drops. We no longer queue the message.',
      '// We no longer retry when the socket drops.',
      // "where" does not make it a position unless the phrase ends the clause.
      '// This is where the total used to be computed by hand.',
      // "once a day" is how often, not a condition.
      '// This job ran once a day and is no longer needed.',
      '// The sync ran once every hour, we no longer do that.',
      '// The sync ran once every 5 minutes, we no longer do that.',
      '// The job ran once every few hours and is no longer needed.',
      '// The config was read once a request, we no longer do that.',
      // A past time, not a condition.
      '// Leftover from when we supported v1, no longer needed.',
      '// This dates back to when the client polled, we no longer do that.',
      // "like" and "unlike" compare with the past, as "than" does.
      '// This is where the rows are merged, unlike how it used to be.',
      '// This is where the rows are merged, similar to how it used to be.',
      '// This is where the totals are computed, the way it used to be.',
      '// This is where the cache is warmed, not lazily like it used to be.',
      // A skipped match leaves the others in force.
      '// The filter no longer applies, and before the fix it crashed.',
      '// The filter no longer applies. We no longer cache it.',
      '// Put it where the row used to be; the id used to be a number.',
    ].map((code) => ({ code, errors: [{ messageId: 'historicalComment' as const }] })),
  ],
});
