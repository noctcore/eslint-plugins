# `noctcore-code-quality/no-conditional-expect`

> An `expect()` that may not run lets a broken test pass.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

An assertion that only runs sometimes lets a test pass with nothing asserted. The classic case is
`try { await f(); } catch (e) { expect(e)... }`: if `f` stops throwing, the `catch` never runs and
the test goes green.

The rule matches on method names, so it covers Jest, Vitest and Bun alike.

## What it flags

`expect(...)`, or `obj.expect(...)` on an identifier (`t.expect`, `chai.expect`), inside a `catch`
clause, anywhere up to the enclosing test or suite callback. A `try` that ends with a `throw` is
reported too. The one exception is under "What it does not flag".

```ts bad filename=src/parse.test.ts
it('rejects bad input', async () => {
  try {
    await parse('');
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
  }
});
```

```ts good filename=src/parse.test.ts
it('rejects bad input', async () => {
  await expect(parse('')).rejects.toBeInstanceOf(ParseError);
});
```

### Branches, with `checkBranches`

With `checkBranches` on, an `expect` in the conditional part of an `if`, a `switch` case, a ternary
or a `&&` / `||` / `??` is reported as well.

```ts bad filename=src/parse.test.ts options={"checkBranches":true}
it('returns the value', () => {
  const result = load();
  if (result.ok) {
    expect(result.value).toBe(1);
  }
});
```

```ts good filename=src/parse.test.ts options={"checkBranches":true}
it('returns the value', () => {
  expect(load()).toEqual({ ok: true, value: 1 });
});
```

## What it does not flag

- Branches, unless `checkBranches` is on. This includes a real gap: assertions that all sit behind
  `if (value)` where nothing asserted `value` pass with zero checks when it is missing.
- A `catch` that cannot be skipped: the last statement of the `try` fails the test on purpose
  (`expect.unreachable()`, `expect.fail()`, `assert.fail()`, `fail()` or `expect(true).toBe(false)`),
  every statement of the `try` is an expression or a declaration (an `if`, a loop, a `return` or a
  `continue` could leave it early), and the first statement of the `catch` requires a class of your own
  with `expect(error).toBeInstanceOf(ParseError)`, where the file imports or declares `ParseError`. The
  runner's failure is not a `ParseError`, so the test fails when nothing else throws. With `Error`,
  `Object` or `AssertionError` as the class, also as `assert.AssertionError` or `globalThis.Error`, or
  with another first assertion, the `catch` could accept that failure and is reported. So are `TypeError`
  and `ReferenceError`: where the runner has no `expect.unreachable` or global `fail`, the call itself
  throws one of them. A class held in a variable, a static member or a test table row is reported too,
  since it can be `Error` itself, and so is a global such as `RangeError`. A renamed import counts by
  the name it has in its own module; a default import of the runner's own error class has none, and is
  taken for a class of yours. A class behind `import Failure = errors.AssertionError` is reported. A `fail` that the file declares or imports is no such ending,
  because it may return.
- Loop bodies, unless `checkLoops` is on.
- A `.catch((error) => expect(error)...)` handler on a promise: it is a call, not a `catch` clause.
- Expects inside tests that a suite-level loop or `if` generates: the search stops at the enclosing
  `it` / `test` / `describe` / `suite` callback.
- A test that calls `expect.assertions(n)` or `expect.hasAssertions()`: a skipped assertion already
  fails it.
- With `checkBranches` on, the test of an `if` and the left side of a logical expression: they run
  unconditionally.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `checkBranches` | `boolean` | `false` | Also treat `if`, `switch` case, ternary and `&&` / `\|\|` / `??` branches as conditional, and report every `catch`, the one that cannot be skipped included. |
| `checkLoops` | `boolean` | `false` | Also treat a `for` / `for...in` / `for...of` / `while` / `do...while` body as conditional, since a loop over an empty collection asserts nothing. |

`checkBranches` is off by default because most branches in a test cannot skip a check: they narrow a
type after its condition was asserted, assert on both arms, or filter a table on purpose. Telling
those apart from a real gap takes the test data, which one file does not show.

`checkLoops` is off by default because loops are mostly noise: on a real 650-file suite, loops made
up 164 of 173 reports, almost all table-driven loops over literal arrays and constant maps.

```js
'noctcore-code-quality/no-conditional-expect': ['error', { checkBranches: true, checkLoops: true }]
```

## When not to use it

If your suites catch an error on purpose and assert on it, and you do not want to rewrite them with
`rejects` or `toThrow`.

## Credits

Based on a rule from [tsforge](https://github.com/boringstack-xyz/tsforge) (MIT). See
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
