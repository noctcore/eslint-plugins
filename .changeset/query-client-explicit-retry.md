---
'@noctcore/eslint-plugin-query': minor
---

Add `query-client-explicit-retry`, an opt-in rule that asks `new QueryClient()` to set `defaultOptions.queries.retry`.

It flags a `QueryClient` imported from a TanStack Query package and created with no config, or with an object literal that has no `defaultOptions.queries.retry` key, because the default of 3 retries with backoff hides outages and multiplies load. A `retry` of any value passes, an unreadable config (an identifier, a call, a spread) is not claimed, and `mutations.retry` is never asked for since it already defaults to 0.

Behaviour change: none for a project that spreads `recommended` as it is, because the rule is left out of the preset.

Action needed: enable `noctcore-query/query-client-explicit-retry` in your config, then set `retry` on each client.

Docs: /rules/query/query-client-explicit-retry/
