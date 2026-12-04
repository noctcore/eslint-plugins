# `noctcore-react/empty-state-requires-error-gate`

> Require an `isEmpty` (or `'empty'` status) derived from `isLoading` or `isPending` to also read an error flag or `data !== undefined`, so a failed first load cannot render as an empty list.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A list hook computes `isEmpty` as "not loading and no rows". When the first load fails, the query is
no longer loading and holds no data, so the expression is true: the screen says "Nothing here" for a
request that never succeeded. A user reads a failed fetch as an empty account, and nothing tells them
to retry. The fix is one more term in the same expression, the error flag or a check that data
arrived.

```ts bad
const isEmpty = !isLoading && notifications.length === 0;
```

```ts good
const isEmpty = !isLoading && !isError && notifications.length === 0;
```

### Severity

Left out of `recommended`. The rule reads names (`isEmpty`, `isLoading`, `isPending` and the error
flags), so it only fits a codebase that follows them. Enable it when your list hooks derive an empty
state from a query's loading flag.

## What it flags

Two shapes, both read from a single expression, each reported only when it reads `isLoading` or
`isPending` (bare or off a result, `query.isLoading`):

- A variable or an object property named `isEmpty`.
- A ternary chain with a branch that is the string `'empty'` (`'empty' as const` too).

The gate has to sit where it works, so position and polarity count. `!!x`, `Boolean(x)` and a
`useMemo` or `useCallback` callback (an expression body, or a single `return`) are unwrapped first.

- In an `&&` chain, a conjunct that rules failure out: a negated error flag (`!isError`,
  `!hasLoadError`, `!(isLoading || isError)`), an error value compared with nothing (`error == null`,
  `error === undefined`) or `isError === false`, a success flag (`isSuccess`, `status === 'success'`,
  `status !== 'error'`), or a data check: `data !== undefined`, `data != null`,
  `typeof data !== 'undefined'`, a bare `data`, `Boolean(data)`, `Array.isArray(data)`, or an
  optional chain on data compared with a literal (`data?.length === 0`, false when data is missing).
  Inside an `||` both sides must do it.
- In a ternary chain, a test that catches failure (`isError`, `status === 'error'`,
  `data === undefined`, `error != null`) on the way to the `'empty'` branch, so the error is tested
  before empty. An `if (isError) return ...` ahead of the declaration in the same function body does
  the same job when it tests a bare flag or `query.error` of a hook result (`other.error` does not).
  A ternary `isEmpty` is judged branch by branch the same way: the branch that can be true on a
  failed load must be gated (`isError ? false : !isLoading && rows.length === 0`). A branch whose test and body
  read neither a loading flag nor query data (`mode === 'search' ? term === '' : ...`) is not judged.
- The built-in error flags are `isError`, `error`, `hasError`, `isLoadError`, `hasLoadError`,
  `loadError` and `isFetchError`, plus the `errorFlags` option. `'error'` and `'success'` only count
  against a status: `status`, `query.status`, a renamed destructure of it, or a name in
  `errorFlags`. `x.data` counts when `x` is a possible query result: bound from a hook call
  (`const query = useQuery()`, `const [a, b] = useQueries(...)`), a parameter or prop of a hook or
  component, or an object whose `isLoading` or `isPending` the same expression reads. `form.data` or
  `event.data` does not, and a bare `data` always counts. A
  renamed destructure (`const { isError: failed } = useQuery()`) counts under its local name, and so
  does a renamed `data`.

The report sits on the `isEmpty` name, or on the outermost ternary.

```ts bad reports=4
const view = { isEmpty: !query.isPending && rows.length === 0 };
const status = isLoading ? 'loading' : rows.length === 0 ? 'empty' : isError ? 'error' : 'ready';
const orError = { isEmpty: !isLoading && (rows.length === 0 || isError) };
const orMissing = { isEmpty: !isLoading && (data === undefined || data.length === 0) };
```

```ts good
const query = useQuery();
const view = { isEmpty: !query.isPending && query.data !== undefined && rows.length === 0 };
const status = isLoading ? 'loading' : isError ? 'error' : rows.length === 0 ? 'empty' : 'ready';
const orError = { isEmpty: !isLoading && !isError && rows.length === 0 };
const orMissing = { isEmpty: !isLoading && data !== undefined && data.length === 0 };
```

## What it does not flag

- An `isEmpty` with no loading flag in it, such as `value.trim() === ''`: a plain emptiness check.
- A destructured `isEmpty` (`const { isEmpty } = useNotifications()`): another hook computed it.
- Class fields (`class A { isEmpty = ... }`) and plain assignments (`isEmpty = ...`): only
  declarations and object properties are checked.
- A name other than `isEmpty` and a string other than `'empty'`.
- `isFetching`, `isInitialLoading` and `status === 'pending'` are not read as loading flags; only the
  two named flags are.
- A gate held under its own name is not recognised: `const failed = isError; const isEmpty =
  !isLoading && !failed && ...` is flagged, because no error flag is in the expression. Put the
  term in the same expression, destructure it under the new name, or list the name in `errorFlags`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `errorFlags` | `string[]` | `[]` | Extra identifier names that count as an error gate, added to the built-in list. |

```js
'noctcore-react/empty-state-requires-error-gate': ['error', {
  errorFlags: ['fetchFailed'],
}]
```

```ts bad options={"errorFlags":["fetchFailed"]}
const isEmpty = !isLoading && !failed && rows.length === 0;
```

```ts good options={"errorFlags":["fetchFailed"]}
const isEmpty = !isLoading && !fetchFailed && rows.length === 0;
```

## When not to use it

When empty states are not derived from a loading flag, or the project has one boundary that renders
every failed load before any list sees it. There the extra term is noise.
