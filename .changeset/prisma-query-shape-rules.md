---
'@noctcore/eslint-plugin-prisma': minor
---

Add four opt-in query-shape rules: `no-query-in-iteration`, `findmany-requires-bound`, `no-external-io-in-transaction` and `prisma-contains-requires-escaped-input`.

Docs: /rules/prisma/no-query-in-iteration/

None of the four is in `recommended`, so a project that spreads `recommended` as-is sees no new errors. Each one reports only once you enable it.

`no-query-in-iteration` reports a Prisma read (`findMany`, `findFirst`, `findUnique`, `count`, `aggregate`, `groupBy` and the `OrThrow` forms) whose innermost loop is a per-element one: an array iterator callback such as `map` or `forEach` (including `Promise.all(xs.map(async ...))`), a `for...of`, a `for...in`, or an index loop (`i < xs.length`). A `$transaction` opened per element with the read in its callback counts too. Keyset sweeps in `while` and `for (;;)` loops, writes, and repository methods that hide a query stay silent.

`findmany-requires-bound` reports a `findMany` with neither `take` nor a scalar equality on a parent id in its `where` (by default `id` or a field ending in `Id`, tuned with `boundFieldPatterns` and `nonBoundingFields`). `in` lists, `OR`, `NOT` and relation filters are not bounds. Deliberate whole-table reads are exempted with `allowIn` or `allowInFunctions`; opaque arguments are not reported.

`no-external-io-in-transaction` reports a call to a configured external service inside a `$transaction` callback, where it holds the connection and row locks until the remote end answers and is not undone by a rollback. `receivers` names the calls (`fetch`, `mailService`, `*Queue.add`) and defaults to `['fetch']` (also caught as `globalThis.fetch` or `window.fetch`); an empty list reports nothing.

`prisma-contains-requires-escaped-input` reports a `contains`, `startsWith` or `endsWith` value in a Prisma filter that is neither a literal nor a call to one of your `escapers`, since Prisma compiles them to a LIKE and `%` or `_` in user input matches every row. It reads the `where` of delegate calls and objects typed as a Prisma where input (`Prisma.*WhereInput`, or one imported from `whereTypeModules`), following pushes, property assignments and inline `map` callbacks, so a `contains` key on an unrelated object stays silent. It needs `escapers` to be useful.

The receiver options of the other rules (`receiverPattern`, `clientProperties`, `txRootNames`) apply to the three rules that match delegate calls, and a client picked at the call site, `(tx ?? this.client).invoice`, counts when either side looks like a client.
