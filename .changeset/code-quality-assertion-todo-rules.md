---
"@noctcore/eslint-plugin-code-quality": minor
---

Three new opt-in rules and two opt-in options. `recommended` is unchanged: a project that spreads it as-is sees no new errors.

`no-dynamic-import-of-static-specifier` reports `import('x')` in a file that also imports or re-exports `x` statically (`import ... from 'x'`, `import 'x'`, `export ... from 'x'`, `export * from 'x'`), because the static import already puts the module in the chunk and the dynamic one splits nothing. Type-only statics are erased and do not count; computed specifiers are ignored; it cannot see a module another file imports statically.

`no-double-assertion` reports `x as unknown as T`, `as any as T`, `as never as T` and `<T><unknown>x` once, on the outer assertion, also through a `!` or `satisfies` between the hops. Files matching `allowIn` are skipped; the default covers test code (test and spec files, `__tests__`, `__mocks__`, `test`, `tests` and `testing` folders, stories, setup files), and setting `allowIn` replaces it. An object literal holding a `jest.fn()` / `vi.fn()` mock (the `mockFactories` option) is left to `typed-mock-over-double-cast`, which uses the same detector, so the two rules never report the same node in any file, as long as both use the same `mockFactories`.

`no-todo-comment` takes a `mode`. `ban` (the default) reports TODO, FIXME, HACK and XXX comment markers in capitals, and the `@todo` tag; lowercase prose such as "a todo item" is left alone unless `ignoreCase` is set. `owner-and-expiry` requires `MARKER(@owner, YYYY-MM-DD)` on every marker and reports it once the date has passed. The `now` option sets the date compared against, so a test never reads the real clock; it must be a real date, and only `owner-and-expiry` reads the clock. A project that bans markers and keeps `skipped-tests-need-tracking` marks a skipped test with an issue URL; the docs of both rules describe the pairing.

`no-pr-reference-comments` gains `issueWords` (`issue 282`, `issues 272 and 214`; a number after an `owner/repo` token passes) and `commitHashes` (a 7 to 12 character hex token with a digit and a letter, within 30 characters after `commit` or `fixed`, or in backticks after a bare `fix`; CSS colours, UUID fragments and `fix:` prefixes are left alone). Both default to `false`, so the rule in `recommended` reports exactly what it did before until you turn them on.
