import { ruleTester } from '@noctcore/eslint-test-utils';

import { noNarrationCommentsRule } from '../../src/rules/no-narration-comments';

ruleTester.run('no-narration-comments', noNarrationCommentsRule, {
  valid: [
    { code: '// Caps concurrent connections to avoid pool exhaustion.' },
    { code: '// WHY: Prisma reuses the pooled connection across requests.' },
    // JSDoc is exempt.
    { code: '/**\n * Now we normalize the error.\n */\nconst x = 1;' },
    // "next" as a word mid-sentence is fine; only leading narration matches.
    { code: '// call next() to continue the middleware chain' },
    // "let's" followed by a premise, not a step.
    { code: "// Let's imagine the list is already sorted." },
    { code: "// Let's say a retry costs twice a first try." },
    { code: "// let's assume every visitor is in one time zone" },
    { code: "// Let's suppose the cache is cold." },
    { code: "// Let's pretend the user is signed in." },
    // The first sentence gives its reason.
    { code: '// First we sort by id, because the merge step needs a stable order.' },
    { code: "// Let's be careful since this path is untested." },
    { code: '// Here we use POST to avoid a body on DELETE.' },
    { code: '// First we call the parent, this is what makes nesting work.' },
    { code: '// First we sort by id, and keep that order,\n// because the merge step needs it.' },
    { code: '/* Now we copy the list,\n * since the caller mutates it. */' },
    // A later line of a sentence that starts above.
    { code: '// If the upload fails the user keeps the work,\n// let\'s hold the draft for a retry.' },
    { code: '  // When the retry is over\n  // now we can drop the draft\nclear();' },
  ],
  invalid: [
    {
      code: '// Now we attach the user to the socket.',
      errors: [{ messageId: 'narrationComment' }],
    },
    {
      code: '// First, we parse the cookies.',
      errors: [{ messageId: 'narrationComment' }],
    },
    {
      code: "// Let's validate the session token.",
      errors: [{ messageId: 'narrationComment' }],
    },
    {
      code: '// Here we join the user room.',
      errors: [{ messageId: 'narrationComment' }],
    },
    ...[
      '// Here we check if the input is a string',
      "// Let's start with empty strings to keep this short",
      // A reason in a later sentence is about something else.
      '// Now we load the rows. The cache is skipped because it is stale.',
      '/*\n * Now we load the rows\n *\n * The cache is skipped because it is stale\n */',
      '/* Now we:\n * - load the rows\n * - skip the cache because it is stale */',
      '// Now we load the rows.\n// The cache is skipped since it is stale.',
      '// First we read the rows\n// Since 2020 they carry an id.',
      // The line above ends a sentence, or is not prose above this line.
      '// The parser returns a string on bad input.\n// Here we check for that.',
      '// Is it a string?\n// Here we check.',
      '// The steps:\n// first we read the file',
      '// The parser returns a string (on bad input.)\n// Here we check for that.',
      '//\n// Now we attach the user',
      '// ----------\n// Now we attach the user',
      '// @ts-expect-error untyped helper\n// Now we log the user',
      '// tslint:disable-next-line\n// Now we log the user',
      '// oxlint-disable-next-line no-console\n// Now we log the user',
      '// deno-lint-ignore no-explicit-any\n// Now we log the user',
      '/* v8 ignore next */\n// Now we log the user',
      '// v8 ignore next\n// Now we log the user',
      '// #region setup\n// Now we create the user',
      '// #endregion\n// Now we create the user',
      // A tool directive or region marker below does not carry the sentence on.
      '// Now we log the user\n// oxlint-disable-next-line no-console -- kept because the CLI has no logger',
      '// Now we build the matrix\n// prettier-ignore because the columns line up',
      // Nor does one above leave it open.
      ...[
        '// cspell:disable-next-line',
        '// jscpd:ignore-start',
        '// stylelint-disable',
        '// noinspection JSUnused',
        '// $FlowFixMe',
        '// @flow',
        // Split, or vitest reads it as this file's own environment.
        `// @vitest-${'environment'} jsdom`,
        '/// <reference types="node" />',
        '//region setup',
        '// region setup',
        '// # region x',
      ].map((directive) => `${directive}\n// now we go`),
      '// Cached for a day\n\n// Now we attach the user',
      'load(); // cached for a day\n// Now we attach the user',
      '// Cached for a day\nload(); // now we attach the user',
      '/* Cached for a day */\n// Now we attach the user',
    ].map((code) => ({ code, errors: [{ messageId: 'narrationComment' as const }] })),
  ],
});
