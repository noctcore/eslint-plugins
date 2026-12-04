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

Two shapes, both read from a single expression:

- A variable or an object property named `isEmpty` whose initializer reads `isLoading` or
  `isPending` (bare or off a result, `query.isLoading`).
- A ternary chain with a branch that is the string `'empty'`, when the whole chain reads one of those
  loading flags.

The expression passes when it also contains any of: an error flag (`isError`, `error`, `hasError`,
`isLoadError`, `hasLoadError`, `loadError`, `isFetchError`, plus the `errorFlags` option), the string
`'error'` (a status compared against it, or a branch labelled with it), or a comparison of `data`
(bare or `query.data`) with `undefined` or `null`. The report sits on the `isEmpty` name, or on the
outermost ternary.

```ts bad reports=2
const view = { isEmpty: !query.isPending && rows.length === 0 };
const status = isLoading ? 'loading' : rows.length === 0 ? 'empty' : 'ready';
```

```ts good
const view = { isEmpty: !query.isPending && query.data !== undefined && rows.length === 0 };
const status = isLoading ? 'loading' : isError ? 'error' : rows.length === 0 ? 'empty' : 'ready';
```

## What it does not flag

- An `isEmpty` with no loading flag in it, such as `value.trim() === ''`: a plain emptiness check.
- A destructured `isEmpty` (`const { isEmpty } = useNotifications()`): another hook computed it.
- A gate with its own name is not recognised: `const failed = isError; const isEmpty = !isLoading &&
  !failed && ...` is flagged, because no error flag is in the expression. Put the term in the same
  expression, or list the name in `errorFlags`.
- A name other than `isEmpty` and a string other than `'empty'`.
- `isFetching`, `isInitialLoading` and `status === 'pending'` are not read as loading flags; only the
  two named flags are.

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
