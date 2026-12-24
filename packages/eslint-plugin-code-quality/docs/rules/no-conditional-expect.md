# `noctcore-code-quality/no-conditional-expect`

> An `expect()` that may not run lets a broken test pass.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

It is in `strict`, not in `recommended`: a `catch` can be checked by an earlier assertion or by the
caller of a helper, which the rule does not see.

An assertion that only runs sometimes lets a test pass with nothing asserted. The classic case is
`try { await f(); } catch (e) { expect(e)... }`: if `f` stops throwing, the `catch` never runs and
the test goes green.

The rule matches on method names, so it covers Jest, Vitest and Bun alike.

## What it flags

`expect(...)`, or `obj.expect(...)` on an identifier (`t.expect`, `chai.expect`), inside a `catch`
clause, anywhere up to the enclosing test or suite callback, unless the `catch` cannot be skipped
(see "What it does not flag").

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
- A `catch` that cannot be skipped. It takes two things together:
  - The `try` ends in one of these, and every statement before it is an expression or a declaration
    (an `if`, a loop, a `return` or a `continue` could leave it early): a `throw`; a failing call
    (`expect.unreachable()`, `expect.fail()`, `assert.fail()`, `fail()` or
    `expect(true).toBe(false)`); or an assertion on something other than a literal, such as
    `expect(result).toBe(1)`, so a run that throws nothing has asserted too. A `.resolves`,
    `.rejects` or `.eventually` assertion, or one with `rejected`, `rejectedWith`, `fulfilled` or
    `become`, counts only when it is awaited and its last word is a call: `.to.be.rejected` is not.
  - An assertion written directly in the `catch`, after nothing but expressions and declarations,
    would turn down another error than the expected one. Either it holds something of the caught
    error (`error.message`, `error.response.status`, `String(error)`) against a value with `toBe`,
    `toEqual`, `toStrictEqual`, `toMatch`, `toContain`, `toContainEqual`, `toMatchObject`,
    `toMatchInlineSnapshot`, `toThrow` or `toThrowError`, or it requires a class of your own with
    `expect(error).toBeInstanceOf(ParseError)`, where the file imports or declares `ParseError`.

```ts good filename=src/parse.test.ts
it('rejects bad input', async () => {
  try {
    await parse('');
    throw new Error('Expected parse to throw');
  } catch (error) {
    expect(error.message).toContain('empty input');
  }
});
```

  A `catch` that would take the test's own failure is still reported: `toBeDefined()`, a `.not`
  matcher, an expected value that the failure holds too (`expect.any(...)`, `undefined`, `'Error'`,
  `Error`, something of the caught error itself, or an object that asks for nothing else, also behind
  `as` or `!`), or `toBeInstanceOf` with `Error`,
  `Object`, `AssertionError`, `TypeError`, `ReferenceError` or another global, also as
  `assert.AssertionError` or `globalThis.Error`. So is a class held in a variable, a static member or
  a test table row, since it can be `Error` itself. A renamed import counts by the name it has in its
  own module; a default import of the runner's own error class has none, and is taken for a class of
  yours. A class behind an alias such as `import Failure = errors.AssertionError` is reported. A `fail`
  that the file declares or imports is no failing call, because it may return.
- Loop bodies, unless `checkLoops` is on.
- A `.catch((error) => expect(error)...)` handler on a promise: it is a call, not a `catch` clause.
- Expects inside tests that a suite-level loop or `if` generates: the search stops at the enclosing
  `it` / `test` / `describe` / `suite` callback.
- A test that calls `expect.assertions(n)` or `expect.hasAssertions()`: a skipped assertion already
  fails it.
- With `checkBranches` on, the test of an `if` and the left side of a logical expression: they run
  unconditionally.

### Limits

- The words of the thrown message are not compared with the expected value. A `catch` that looks for
  text which your own `throw new Error('...')` also contains is quiet, and passes when nothing else
  throws. A class is not compared either: a `try` that ends in `throw new ParseError()` and a `catch`
  that requires `ParseError` is quiet.
- A check that something is absent, written as a value (`expect(error.message.includes(secret)).toBe(false)`),
  is quiet although the test's own failure passes it.
- So is the caught error compared with itself inside a wrapper, such as
  `toMatchObject({ message: e.message })` or a template literal.
- `expect(load())['rejects']`, written with brackets, is not read as `.rejects`, so it counts as
  having asserted without `await`.
- Some rarer spellings of a value the failure holds are not recognised, such as ``toBe(`Error`)``,
  `toContain('')` or `expect(error.constructor).toBe(globalThis.Error)`.
- A `try` that ends in an assertion can have that assertion's failure caught. The `catch` then has to
  turn it down, which the rule judges only by the matcher.
- Any `expect.*` matcher as the expected value counts as taking the test's own failure, so a `catch`
  that only holds `expect.stringContaining(...)` or `expect.objectContaining(...)` against the error is
  reported although it turns the failure down.
- A check made somewhere else (by the caller of a helper, or by an earlier `toThrow` on the same call)
  is not seen, and the `catch` is reported.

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
