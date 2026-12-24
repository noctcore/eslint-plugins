# `noctcore-code-quality/no-focused-tests`

> Ban `.only` / `fdescribe` / `fit` so a focused test never silently lands in CI.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💡 Offers editor suggestions · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A focused test (`it.only`, `fdescribe`, …) silences the rest of the suite. Committed by accident it
turns a green CI run into a lie — the suite "passes" because almost none of it ran. This rule makes a
focused test a lint error so it can't merge.

## What it flags

- `.only` resolved back to a `it` / `describe` / `test` runner, including chained modifiers
  (`test.concurrent.only`, `describe.concurrent.only`).
- The Jest/Jasmine focused-call forms `fdescribe(...)`, `fit(...)`, `ddescribe(...)`, when the name is
  a runner's: a global, an import from `@jest/globals`, `@playwright/test`, `bun:test`, `jasmine`,
  `mocha`, `node:test` or `vitest`, an ambient `declare`, or a value read from one of these, from
  `it`, `test`, `describe` or from `globalThis`.

```ts bad filename=src/example.test.ts reports=3
it.only('runs', () => {});
test.concurrent.only('case', () => {});
fdescribe('suite', () => {});
```

```ts good filename=src/example.test.ts
it('runs', () => {});
layout.fit('contain'); // not a test runner
```

```ts good filename=src/cluster.test.ts
function fit(points) {
  return model.cluster(points);
}

it('clusters', () => {
  expect(fit([])).toEqual([]);
});
```

### Suggestion

Reports offer an editor suggestion (not an autofix, so `--fix` never undoes a focus you are using
mid-debug) that removes `.only`, or replaces `fit` / `fdescribe` / `ddescribe` with `it` / `describe`.

## What it does not flag

- `.only` on something that is not a test runner (`queue.only(...)`, `db.batch.only(...)`), and a plain
  variable named `only`.
- A method named `fit` on some object (`layout.fit('contain')`): only a bare name counts.
- `fit`, `fdescribe` or `ddescribe` that the file declares itself (a function, a parameter, a variable
  holding something else) or imports from a module that is no test runner: it is some other function.
- `.only` on an `it`, `test` or `describe` that is a parameter, a function or a class of the file
  (`rows.filter((it) => it.only(true))`).
- `.only` read as a value rather than called (`RuleTester.itOnly = it.only`): nothing is focused.
- Skipped tests (`it.skip`, `xit`): see [`skipped-tests-need-tracking`](./skipped-tests-need-tracking.md).

### Limits

- A module of your own that re-exports `fit` or `fdescribe` from a runner is not followed, so a test
  focused through it is missed.
- `.only` on an imported or assigned `it`, `test` or `describe` is reported, because fixture modules
  and `base.extend()` hand a runner on. So is `.only` on an unrelated variable with one of these names.

## When not to use it

You almost always want this on. Disable only in throwaway scratch suites.
