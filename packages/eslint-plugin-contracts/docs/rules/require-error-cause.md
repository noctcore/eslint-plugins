# `noctcore-contracts/require-error-cause`

> Re-throwing inside a `catch` without `{ cause }` severs the chain to the original error. 🔧

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 🔧 Fixable with `--fix` · 💡 Offers editor suggestions · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

When you catch an error and throw a new one, the new error is what reaches your logger. If you do not
forward the caught error as `cause`, the underlying failure — its message, stack, and any nested
cause — is gone. The stack you see points only at the re-throw site. `Error`'s standard `cause`
option (and every `*Error` subclass that forwards it) preserves the chain:

```ts good
try {
  await db.query(sql);
} catch (err) {
  throw new QueryError('load failed', { cause: err }); // chain intact
}
```

## What it flags

A `throw new SomeError(...)` inside a `catch` block when **no** argument carries a `cause` property and
the caught error is not handed to the new error another way (see below).

A `throw` nested in a closure declared inside the catch is still flagged: the binding is genuinely in
scope there. Nested `try/catch` uses the nearest binding.

```ts bad reports=2
// drops the cause: autofixes to `new Error('failed', { cause: err })`
try { work(); } catch (err) { throw new Error('failed'); }

// a custom error: reported with a suggestion, not an autofix
try { work(); } catch (err) { throw new HttpError('failed', { status: 500 }); }
```

```ts good
try { work(); } catch (err) { throw new Error('failed', { cause: err }); }
try { work(); } catch (err) { throw err; }
```

### Fix

For the built-in errors (`Error`, `TypeError`, `RangeError`, `ReferenceError`, `SyntaxError`,
`EvalError`, `URIError`) and any constructor listed in `autofixConstructors`, an autofix attaches
`{ cause: <binding> }`. For any other `*Error` / `*Exception` the same edit is offered as a
suggestion: a custom constructor may not take an options argument in its last position, and
appending one is then a type error, or silently drops the cause in JS
(`new AppError('E_RUN', 'run failed')` would become a three-argument call). The edit:

- one argument (`new Error('msg')`) → appends a new options object;
- an existing options object → merges `cause` in;
- an empty options object (`{}`) → fills it.

A zero-argument `new SomeError()` is **reported but not autofixed** — inserting an options object as
the first argument could clobber a positional message the rule cannot see.

## What it does not flag

Deliberately conservative:

- Only constructors whose simple name ends in `Error` or `Exception` are treated as errors
  (`Error`, `TypeError`, `ValidationError`, `HttpException`). Throwing `new Response(...)` for
  control flow is not policed.
- Fires only when the enclosing catch binds a plain identifier (`catch (err)`). A parameterless
  `catch {}` or a destructured binding (`catch ({ message })`) has no single name to attach, so the
  throw is left alone.
- Any `cause` property (whatever its value), and any spread the rule cannot see through, counts as
  "has a cause" and suppresses the report — a hand-written cause is never second-guessed.
- A bare re-throw of the caught error (`throw err`).

### The caught error passed another way

The chain is kept when the caught error object itself, not a part of it, is:

- the value of a property in an object argument, under any key but `message` (`{ err }`,
  `{ original: err }`), or a direct argument (`new ConflictError(err)`), for a constructor that is not
  built in and not listed in `autofixConstructors`;
- an element of the list given to `AggregateError`.

```ts good
try { work(); } catch (err) { throw new StorageError({ err, message: 'save failed' }); }
try { work(); } catch (err) { throw new ConflictError(err); }
try { work(); } catch (err) { throw new AggregateError([err], 'save failed'); }
```

The rule cannot see into a constructor of yours. One that drops the value or turns it into text loses
the chain without a report; list it in `autofixConstructors` to require `cause` again. `Error`, the
other built-in errors, `DOMException` and the `WebAssembly` errors read only `cause`, so
`new Error(err)` still reports, and so does anything made from the error, such as `err.message` or
`` `${err}` ``. A parameter or variable that reuses the name of the caught error is another value, and
so is a caught variable that is assigned again (`err = err.message`, also `err = toError(err)`).

```ts bad reports=2
try { work(); } catch (err) { throw new Error(String(err)); }
try { work(); } catch (err) { throw new StorageError({ message: err }); }
```

### Known limits

Two kinds of correct code still report. A rebuilt error that copies the caught error's fields
(`if (err instanceof ApiError) throw new ApiError({ code: err.code })`), because one file cannot tell
whether enough was carried over. And a `catch` around a `return` without `await`, which the rejection
never reaches, because one file cannot tell whether the call is async.

**In `recommended`:** no. It is in `strict`, because one file cannot tell an error that is lost from
one that is restated on purpose, such as a not-found error translated into your own.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `autofixConstructors` | `string[]` | the built-in error names | Constructors whose last argument takes `{ cause }`, so the edit is applied by `--fix`. Setting it replaces the default. |

```js
'noctcore-contracts/require-error-cause': ['error', { autofixConstructors: ['Error', 'TypeError', 'AppError'] }]
```

## When not to use it

If your error classes do not accept an options object with `cause` (pre-ES2022 targets without a
polyfill), or you deliberately model errors without chaining, leave this rule off.
