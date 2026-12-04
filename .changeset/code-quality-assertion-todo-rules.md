---
"@noctcore/eslint-plugin-code-quality": minor
---

Three new opt-in rules and two opt-in options. `recommended` is unchanged: a project that spreads it as-is sees no new errors.

`no-dynamic-import-of-static-specifier` reports `import('x')` in a file that also imports or re-exports `x` statically (`import ... from 'x'`, `import 'x'`, `export ... from 'x'`, `export * from 'x'`), because the static import already puts the module in the chunk and the dynamic one splits nothing. Type-only statics are erased and do not count; computed specifiers are ignored; it cannot see a module another file imports statically.

`no-double-assertion` reports `x as unknown as T`, `x as any as T` and `<T><unknown>x` once, on the outer assertion. Files matching `allowIn` are skipped; the default covers test files, where `typed-mock-over-double-cast` owns the double cast of a mock object, so the two rules never report the same node. Setting `allowIn` replaces that default.

`no-todo-comment` takes a `mode`. `ban` (the default) reports TODO, FIXME, HACK and XXX comment markers; `owner-and-expiry` requires `TODO(@owner, YYYY-MM-DD)` and reports it once the date has passed. The `now` option sets the date compared against, so a test never reads the real clock. A project that bans markers and keeps `skipped-tests-need-tracking` marks a skipped test with an issue URL; the docs of both rules describe the pairing.

`no-pr-reference-comments` gains `issueWords` (`issue 282`, `issues 272 and 214`; a number after an `owner/repo` token passes) and `commitHashes` (a 7 to 12 character hex token with a digit and a letter, within 30 characters after `commit`, `fix` or `fixed`). Both default to `false`, so the rule in `recommended` reports exactly what it did before until you turn them on.
