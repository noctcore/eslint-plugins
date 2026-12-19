# @noctcore/eslint-plugin-query

## 0.4.1

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Patch Changes

- Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster. ([#456](https://github.com/noctcore/eslint-plugins/pull/456))

- Updated dependencies: `@noctcore/eslint-utils@0.4.0`

## 0.4.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-04](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-04).

### Minor Changes

- Add `query-client-explicit-retry`, an opt-in rule that asks `new QueryClient()` to set `defaultOptions.queries.retry`. ([#424](https://github.com/noctcore/eslint-plugins/pull/424), [docs](https://noctcore.github.io/eslint-plugins/rules/query/query-client-explicit-retry/))

  **Behaviour change:** none for a project that spreads `recommended` as it is, because the rule is left out of the preset.

  **Action needed:** enable `noctcore-query/query-client-explicit-retry` in your config, then set `retry` on each client.

## 0.3.2

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01), [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f)]:
  - @noctcore/eslint-utils@0.3.1

## 0.3.1

### Patch Changes

- Updated dependencies [[`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3), [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f), [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9), [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c), [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf)]:
  - @noctcore/eslint-utils@0.3.0

## 0.3.0

### Minor Changes

- [#256](https://github.com/noctcore/eslint-plugins/pull/256) [`7969cc7`](https://github.com/noctcore/eslint-plugins/commit/7969cc7245710ceda5909e80c8f481769c68778a) Thanks [@Shironex](https://github.com/Shironex)! - Add the opt-in `prefix-query-key-must-use-set-queries-data` rule. In a file where a query hook (`useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery` or `queryOptions`) builds its key as `[...PREFIX, extra]`, it reports `setQueryData(PREFIX, ...)` and `getQueryData(PREFIX)`, which address an exact key no hook reads, and suggests `setQueriesData` / `getQueriesData`. The rule stays silent when the bare `PREFIX` is itself the `queryKey` of a hook in the file, and it never reports `cancelQueries`, `removeQueries`, `resetQueries` or `invalidateQueries`. The analysis is per file and lexical, which the rule doc states. `methods` replaces the default exact-key methods and `queryHooks` adds hook names.
  
  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-query/prefix-query-key-must-use-set-queries-data': 'error'`.

- [#257](https://github.com/noctcore/eslint-plugins/pull/257) [`9847a7b`](https://github.com/noctcore/eslint-plugins/commit/9847a7b2479681b38f710957e4e688b7f19b7024) Thanks [@Shironex](https://github.com/Shironex)! - Add the opt-in `query-fn-must-not-swallow-error` rule. It reports a `return <value>` inside a `catch` clause of an inline `queryFn`, and a `.catch(() => value)` handler that returns a value on the promise the `queryFn` returns, because either turns a failed request into cached data: the query reports success, never reaches its error state and never retries. It reads `useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery`, `queryOptions` and each element of `useQueries({ queries: [...] })`. A rethrow, `Promise.reject(...)`, a bare or `undefined` return, a return inside a nested function, and a `queryFn` given by name are left alone.
  
  `allowComment` (default `allow-silent`) sets the escape marker: a `// allow-silent: <reason>` comment with a non-empty reason on the line directly above the reported node silences it. `queryFnProperties` (default `['queryFn']`) lists the option keys that are checked, and a configured list replaces the default rather than adding to it.
  
  The rule is not in `recommended`, so a project spreading `recommended` sees no new errors. Enable it with `'noctcore-query/query-fn-must-not-swallow-error': 'error'`.

## 0.2.0

### Minor Changes

- [#209](https://github.com/noctcore/eslint-plugins/pull/209) [`3337983`](https://github.com/noctcore/eslint-plugins/commit/333798315068ceb7e55df08e5655d93c991c0fc6) Thanks [@Shironex](https://github.com/Shironex)! - Add the opt-in rule `query-key-must-be-constant`. It flags an inline key array that starts with a string or template literal, in the `queryKey` or `mutationKey` of `useQuery`, `useInfiniteQuery`, `useSuspenseQuery`, `useSuspenseInfiniteQuery`, `useMutation`, `queryOptions` and each element of `useQueries({ queries })`, and in `invalidateQueries`, `setQueryData`, `removeQueries`, `getQueryData` and `prefetchQuery`, both as a filter object and as a positional first argument. Constants, key factory calls, arrays that start with a spread and test files are left alone; `keyHookNames`, `clientMethodNames` and `allowIn` adjust the scope. The rule is not in `recommended`, so a project spreading `recommended` sees no new errors.

## 0.1.0

### Minor Changes

- [#167](https://github.com/noctcore/eslint-plugins/pull/167) [`8aed9ba`](https://github.com/noctcore/eslint-plugins/commit/8aed9ba1f6179e5711abd6f44a470be5985436df) Thanks [@Shironex](https://github.com/Shironex)! - New package `@noctcore/eslint-plugin-query` for TanStack Query and tRPC, starting at 0.1.0 with three rules:
  
  - `trpc-invalidate-with-path-key` (in `recommended` at `error`, autofix): invalidating, refetching, cancelling, removing or resetting a tRPC procedure through an input-less `queryKey()` / `queryFilter()` misses its infinite queries; use `pathKey()` / `pathFilter()`.
  - `effect-fired-mutation-must-bind-callbacks` (in `recommended` at `error`): a `mutate(vars, { onSuccess })` inside an effect loses its callback when the observer detaches; put the callbacks on `useMutation`.
  - `mutation-requires-error-handling` (opt-in): a `useMutation` with no `onError` on the hook, none at the call, no `catch` around `mutateAsync` and no read of its error state. It resolves the hook's options and follows the result before reporting, and stays silent when it cannot tell.

### Patch Changes

- Updated dependencies [[`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3), [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5), [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c), [`bd8ee6a`](https://github.com/noctcore/eslint-plugins/commit/bd8ee6afedd488ed8f582c0d3d9293db44cca7a7), [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70), [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5), [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d)]:
  - @noctcore/eslint-utils@0.2.0
