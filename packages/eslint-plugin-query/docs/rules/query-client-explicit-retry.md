# `noctcore-query/query-client-explicit-retry`

> Require `new QueryClient()` to set `defaultOptions.queries.retry` explicitly: the default of 3 retries with backoff hides outages and multiplies load.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

TanStack Query retries a failed query 3 times with exponential backoff unless told otherwise. That
hides a real outage behind several seconds of spinner, multiplies the load on a backend that is
already struggling, and retries errors that can never succeed: a 401, a 404, a validation failure.
The default is a decision someone should make on purpose, so the rule asks for it to be written
down, as `false`, a number or a predicate.

```ts bad
const client = new QueryClient();
```

```ts good
const client = new QueryClient({
  defaultOptions: { queries: { retry: shouldRetryQuery } },
});
```

### Severity

Left out of `recommended`. The default of 3 is a reasonable choice for many apps, so asking every
`QueryClient` to spell it out is a convention to opt into.

## What it flags

`new QueryClient(...)` (or `ns.QueryClient`) whose config is readable and lacks
`defaultOptions.queries.retry`: no argument at all, an object literal with no `defaultOptions`, one
with no `queries`, or a `queries` object without a `retry` key. The report sits on the `new`
expression.

```ts bad reports=3
const a = new QueryClient();
const b = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });
const c = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } });
```

```ts good
const a = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const b = new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: 1 } } });
const c = new QueryClient({ defaultOptions: { queries: { retry: 2 }, mutations: { retry: 2 } } });
```

## What it does not flag

- Any `retry` key under `defaultOptions.queries`, whatever its value (`false`, a number, a function,
  an identifier).
- A config the rule cannot read: an identifier, a call, a spread anywhere along the path, a computed
  key. It does not claim what it cannot see.
- `mutations.retry`. It defaults to 0, so leaving it out is already the safe choice and the rule
  does not ask for it. Setting only `mutations.retry` does not satisfy the rule.
- Other constructors such as `new QueryCache()`.
- A per-query `retry` on `useQuery`: the rule is about the client's default.

## When not to use it

When the default of 3 retries is what you want everywhere, or the retry policy is set per query.
