# @noctcore/eslint-plugin-code-quality

Portable code-quality, comment-hygiene and test-discipline rules: catches vacuous tests, focused or
untracked skipped tests, and comments that rot. Every rule keys off code and generic file-path
globs, never a specific repo layout.

**Docs:** [noctcore.github.io/eslint-plugins/packages/code-quality](https://noctcore.github.io/eslint-plugins/packages/code-quality/)

`configs.strict` is not a good fit for a team that writes explanatory step-by-step comments on purpose.

## Requirements

- ESLint 9 or 10, flat config (`eslint.config.js`) only.
- `configs.recommended` registers the plugin and sets rule severities, nothing else. It sets no
  `files` and no parser, so it applies to whatever files the rest of your config lints. To lint
  TypeScript, add a `files` pattern and `@typescript-eslint/parser`, as in the quick start.

## Install

```sh
bun add -D @noctcore/eslint-plugin-code-quality @typescript-eslint/parser   # or npm i -D / pnpm add -D
```

## Quick start

```js
// eslint.config.js
import tsParser from '@typescript-eslint/parser';
import codeQuality from '@noctcore/eslint-plugin-code-quality';

export default [
  {
    ...codeQuality.configs.recommended,
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
  },
  // Optional: turn on a `strict` rule by itself, with its options.
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'noctcore-code-quality/no-process-exit': ['error', { allowIn: ['**/scripts/**'] }],
    },
  },
];
```

### Test files only

`configs.tests` holds the test-discipline rules of `recommended` (`no-focused-tests`,
`skipped-tests-need-tracking`, `no-swallowed-assertion`,
`fake-timers-must-be-restored`) with
`files` already set to `**/*.{test,spec}.*` and `**/__tests__/**` in every JS and TS extension, so
the test rules need no hand-written globs. Spread it where you turn the test rules on one by one
today; it changes nothing for a config that already spreads `recommended`, which runs the same rules
on every file.

```js
// eslint.config.js
export default [
  { ...codeQuality.configs.tests, languageOptions: { parser: tsParser } },
];
```

## Strict preset

`configs.strict` is `recommended` plus the house rules: `no-bare-date-now`,
`no-conditional-expect`, `no-narration-comments`, `no-process-exit`,
`no-real-network-in-unit-tests`, `no-vacuous-expect`, `prefer-early-return`. A house
rule holds in a codebase that follows the same convention and reports widely in one that does not,
so it is one spread away instead of on by default.

`prefer-early-return` is a style preference with no fix, and `no-bare-date-now` asks for a project
clock seam (`nowMs()` / `now()`) that a codebase without one does not have. `no-vacuous-expect` is
here because a presence or `typeof` check is sometimes the outcome a test is about, and the syntax
does not show which. `no-process-exit` is here because one file does not show who calls a function
that exits, and `no-narration-comments` because its words do not show whether a step comment adds a
fact. `no-conditional-expect` is here because a `catch` can be checked by an earlier assertion or by
the caller of a helper, which the rule does not see, and `no-real-network-in-unit-tests` because it
does not recognise a server whose `listen` call is in another file.

```js
// eslint.config.js
export default [
  {
    ...codeQuality.configs.strict,
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
  },
];
```

**Upgrading to 1.0:** `recommended` no longer turns on `no-bare-date-now`, `prefer-early-return`. To keep the 0.x behaviour, spread
`configs.strict` where you spread `configs.recommended`, or enable the rules you want one by one.

## Opt-in rules

Some rules are exported but left out of `recommended`. `interface-prefix-i` and
`no-template-trim-empty-ternary` are house style, not correctness. The test-discipline rules in the
second block need a per-project fact before they are precise, such as which files are unit tests,
so each one takes its options from your project. `prefer-web-first-page-assertions` only means
something in Playwright specs, so the third block scopes it to them. `no-dynamic-import-of-static-specifier`,
`no-double-assertion` and `no-todo-comment` are stricter house policies a project adopts on purpose.
`no-pr-reference-comments` is in `recommended`; its `issueWords` and `commitHashes` options widen it
and are off until you set them.

```js
// eslint.config.js
export default [
  // ...the quick start's entries, then:
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    rules: {
      'noctcore-code-quality/interface-prefix-i': 'error',
      'noctcore-code-quality/no-template-trim-empty-ternary': 'error',
      'noctcore-code-quality/no-dynamic-import-of-static-specifier': 'error',
      'noctcore-code-quality/no-double-assertion': ['error', {
        allowIn: ['**/database/**', '**/*.{spec,test}.{ts,tsx}', '**/__tests__/**'],
      }],
      // Ban markers; with owner-and-expiry, require TODO(@owner, YYYY-MM-DD) instead.
      'noctcore-code-quality/no-todo-comment': ['error', { mode: 'ban' }],
      'noctcore-code-quality/no-pr-reference-comments': ['error', {
        issueWords: true,
        commitHashes: true,
      }],
    },
  },
  {
    files: ['**/*.{test,spec}.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    rules: {
      'noctcore-code-quality/no-message-only-throw-assertion': ['error', {
        assertionHelpers: ['^expectRejectsDomainError$'],
      }],
      'noctcore-code-quality/no-sleep-in-unit-tests': ['error', {
        integrationMarkers: ['.integration.', '/e2e/'],
      }],
      'noctcore-code-quality/no-real-clock-in-unit-tests': ['error', {
        clockModules: ['**/common/clock'],
      }],
      'noctcore-code-quality/typed-mock-over-double-cast': ['error', {
        allowTargets: ['PrismaService'],
      }],
    },
  },
  {
    files: ['e2e/**/*.spec.ts'],
    languageOptions: { parser: tsParser },
    rules: {
      'noctcore-code-quality/prefer-web-first-page-assertions': 'error',
    },
  },
];
```

## Rules

<!-- begin generated rules -->
<!-- Generated by `bun run docs:readmes` from each rule's meta. Do not edit by hand. -->

✅ on in `recommended` (error) · ☑️ on in `strict` only (error) · 🔘 opt-in: in neither preset, enable it yourself · ⚙️ needs options · 🔧 `--fix` · 💡 suggestions · 💭 needs type info · ❌ deprecated

| Rule | Description | Preset | ⚙️ | 🔧 | 💡 | 💭 |
| --- | --- | :-: | :-: | :-: | :-: | :-: |
| [`fake-timers-must-be-restored`](https://noctcore.github.io/eslint-plugins/rules/code-quality/fake-timers-must-be-restored/) | Require `useRealTimers()` where a later test could inherit a fake clock from `useFakeTimers()`. | ✅ |  |  |  |  |
| [`interface-prefix-i`](https://noctcore.github.io/eslint-plugins/rules/code-quality/interface-prefix-i/) | Interface names must be prefixed with `I` followed by an uppercase letter. Module/global augmentations are exempt. | 🔘 |  |  |  |  |
| [`no-bare-date-now`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-bare-date-now/) | Disallow bare `Date.now()` / `new Date()` in business logic. Read wall-clock time through a shared `clock` util (`nowMs()` / `now()`) so time is mockable. | ☑️ |  |  |  |  |
| [`no-conditional-expect`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-conditional-expect/) | Disallow `expect()` inside a `catch` that may not run (branches and loops by option): a skipped assertion lets a broken test pass. | ☑️ |  |  |  |  |
| [`no-double-assertion`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-double-assertion/) | Disallow `x as unknown as T` (and `as any as T`, `as never as T`, `<T><unknown>x`) outside test code: the double assertion switches type checking off for that value. | 🔘 |  |  |  |  |
| [`no-dynamic-import-of-static-specifier`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-dynamic-import-of-static-specifier/) | Disallow `import('x')` in a file that also imports or re-exports `x` statically: the static import already puts the module in the chunk, so the dynamic import splits nothing. | 🔘 |  |  |  |  |
| [`no-elided-code-comments`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-elided-code-comments/) | Disallow comments that stand in for elided code ('// ... existing code ...', '// rest of the function unchanged', '// your code here'). They are what an agent leaves when it rewrites a file from an abbreviated draft, and the code they replaced has usually been deleted. | ✅ |  |  |  |  |
| [`no-focused-tests`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-focused-tests/) | Ban focused tests (it.only / describe.only / test.only, fdescribe / fit / ddescribe) so a focused test never silently lands in CI. | ✅ |  |  | 💡 |  |
| [`no-historical-comments`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-historical-comments/) | Disallow comments that frame code relative to what it used to do or to a past incident ('before the fix', 'after the refactor', 'we used to', 'no longer'). Source comments describe the current invariant; history belongs in the commit message or PR description, where it does not rot when the code changes again. | ✅ |  |  |  |  |
| [`no-message-only-throw-assertion`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-message-only-throw-assertion/) | Disallow `toThrow()` with no argument or with only a message: any error passes, including a `TypeError` from a broken mock. Pin the error class. | 🔘 |  |  |  |  |
| [`no-narration-comments`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-narration-comments/) | Disallow narrative comments like 'Here we...', 'Now we...', 'First, we...'. These read as step-by-step prose and add no information a future reader cannot get from the code itself. Often a tell that the comment was generated by an agent describing its own changes. | ☑️ |  |  |  |  |
| [`no-pr-reference-comments`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-pr-reference-comments/) | Disallow PR/issue references in comments. They belong in commit messages and PR descriptions, where they do not rot when the repo moves, the issue tracker migrates, or the numbering changes. | ✅ |  |  |  |  |
| [`no-process-exit`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-process-exit/) | Disallow `process.exit()` outside bootstrap/shutdown paths and standalone CLIs. Application and service code must throw or reject so the lifecycle can shut down gracefully. | ☑️ |  |  |  |  |
| [`no-real-clock-in-unit-tests`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-real-clock-in-unit-tests/) | Unit tests must not read the real clock (`Date.now()`, `new Date()`) unless the file fakes it; an offset from now (`Date.now() + 60_000`) is allowed. | 🔘 |  |  |  |  |
| [`no-real-network-in-unit-tests`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-real-network-in-unit-tests/) | Unit tests must not perform real network I/O: mock the HTTP client, or move the test to an integration suite. | ☑️ |  |  |  |  |
| [`no-sleep-in-unit-tests`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-sleep-in-unit-tests/) | Unit tests must not sleep on the real clock (`new Promise((r) => setTimeout(r, n))`, `timers/promises`): fake the timers or wait for the condition. | 🔘 |  |  |  |  |
| [`no-swallowed-assertion`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-swallowed-assertion/) | Disallow assertions inside a `try` whose `catch` neither rethrows nor asserts, and `.catch()` handlers that swallow an `expect(...).rejects`/`.resolves` failure: the assertion fails, the error is dropped, and the test passes. | ✅ |  |  |  |  |
| [`no-template-trim-empty-ternary`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-template-trim-empty-ternary/) | Disallow inline `<template>.trim() === '' ? fallback : <template>.trim()` patterns. Extract to a named utility so the expression is built once and is unit-testable in one place. | 🔘 |  |  |  |  |
| [`no-todo-comment`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-todo-comment/) | Ban TODO, FIXME, HACK and XXX comment markers, or in `owner-and-expiry` mode require `TODO(@owner, YYYY-MM-DD)` and report it once the date has passed. | 🔘 |  |  |  |  |
| [`no-vacuous-expect`](https://noctcore.github.io/eslint-plugins/rules/code-quality/no-vacuous-expect/) | Disallow vacuous expects (`typeof` checks, literal tautologies, a sole `toBeDefined`, a sole presence check on the render root): a test must assert behaviour that a real regression would break. | ☑️ |  |  |  |  |
| [`prefer-early-return`](https://noctcore.github.io/eslint-plugins/rules/code-quality/prefer-early-return/) | Prefer guard clauses (early return) over wrapping the whole function body in a multi-statement `if` without an `else`. | ☑️ |  |  |  |  |
| [`prefer-web-first-page-assertions`](https://noctcore.github.io/eslint-plugins/rules/code-quality/prefer-web-first-page-assertions/) | Disallow asserting on a one-shot Playwright page read (`expect(page.url())`, `expect(await page.title())`): the check runs once, possibly before the navigation lands. Use the retrying `toHaveURL` / `toHaveTitle`. | 🔘 |  |  | 💡 |  |
| [`skipped-tests-need-tracking`](https://noctcore.github.io/eslint-plugins/rules/code-quality/skipped-tests-need-tracking/) | Skipped tests (`.skip` / `.fixme` / `xit` / `xdescribe`, and unconditional `node:test` `{ skip }` / `{ todo }` / `t.skip()`) must carry a tracking marker (an issue URL or `TODO(@owner)`) on or above the line, so the debt has an owner instead of rotting silently. | ✅ |  |  | 💡 |  |
| [`typed-mock-over-double-cast`](https://noctcore.github.io/eslint-plugins/rules/code-quality/typed-mock-over-double-cast/) | Disallow an object literal of `jest.fn()` / `vi.fn()` mocks cast `as unknown as T`: the double cast switches type checking off, so a mock of a renamed or removed method keeps passing. | 🔘 |  |  |  |  |
<!-- end generated rules -->

## Severity policy

Every rule is `error` or `off`, never `warn`: a warning is a rule nobody obeys. See the
[severity policy](https://noctcore.github.io/eslint-plugins/getting-started/#severity-policy).

## Credits

`no-vacuous-expect`, `no-conditional-expect`, `fake-timers-must-be-restored` and
`no-real-network-in-unit-tests` are ported from [tsforge](https://github.com/boringstack-xyz/tsforge)
(MIT). See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
