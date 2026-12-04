# `noctcore-prisma/no-query-in-iteration`

> A Prisma read inside a per-element loop runs once per item. Read the set once, before the loop.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A read issued once per element of a collection is the N+1 shape: one round trip per item where one
query would do. At ten items nobody notices. At a thousand the request queues on the connection
pool, and the endpoint that was fast in review is the slowest one in production. `Promise.all` does
not fix it: the reads run side by side, but there are still N of them, each holding a connection.

```ts bad
const employees = await Promise.all(
  ids.map((id) => this.prisma.employee.findUnique({ where: { id } })),
);
```

```ts good
const employees = await this.prisma.employee.findMany({ where: { id: { in: ids } } });
```

## What it flags

A model-delegate read (`findMany`, `findFirst`, `findFirstOrThrow`, `findUnique`,
`findUniqueOrThrow`, `count`, `aggregate`, `groupBy`) on a Prisma client, when the innermost loop
around it is a per-element loop:

- a callback of an array iterator: `map`, `flatMap`, `forEach`, `filter`, `reduce`, `reduceRight`,
  `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, and `Array.from(xs, callback)`;
- the body of a `for...of` (including `for await...of`) or a `for...in`;
- the body of an index loop whose test reads a `.length` (`for (let i = 0; i < xs.length; i++)`).

```ts bad reports=2
for (const order of orders) {
  const customer = await prisma.customer.findUnique({ where: { id: order.customerId } });
  const open = await prisma.invoice.count({ where: { customerId: customer.id } });
}
```

```ts good
const customers = await prisma.customer.findMany({
  where: { id: { in: orders.map((order) => order.customerId) } },
  include: { _count: { select: { invoices: true } } },
});
```

A call is a Prisma read when it is `<client>.<model>.<method>(...)` and the client looks like a
Prisma client: a name in it matches `receiverPattern`, it is one of `clientProperties`, or its root
is one of `txRootNames`. A client picked at the call site, `(tx ?? this.client).employee`, counts
when either side does.

## What it does not flag

**Keyset sweeps and capped batch loops.** When the innermost loop around the read is a `while`, a
`do...while` or any `for (;;)` that does not count up to a `.length`, it reads one bounded page per
turn, which is the remedy for an unbounded read, not a defect. The innermost loop decides, so a
sweep nested inside a `for...of` over a few retention passes stays silent, and a `map` inside a
sweep is reported.

```ts good
for (;;) {
  const batch = await prisma.auditLog.findMany({ where, take: 500, cursor });
  if (batch.length === 0) break;
  cursor = { id: batch[batch.length - 1].id };
}
```

Also not reported:

- **Writes.** A write per element usually carries per-row data, and batching it is a different
  trade. `prisma-write-in-transaction` covers the atomicity side.
- **A read evaluated once before the loop**, in the iterable of a `for...of` or before `.map`:
  `for (const u of await prisma.user.findMany({ take: 10 }))`.
- **A function declared in a loop but not passed to an iterator.** The search stops at any function
  boundary that is not an iterator callback, since such a function may run once or never.
- **Repository methods.** `this.contractRepository.findById(id)` in a loop may hide a query, but it
  is not visible as a Prisma call, so it is out of scope. Following calls into repositories would
  need type information and a call graph.
- **A delegate bound to a local first** (`const delegate = tx.invoice; delegate.findMany()`), which
  has no model accessor at the call.

Prisma batches concurrent `findUnique` calls with the same selection that start in the same tick
into one query, so a `Promise.all(ids.map(id => ...findUnique(...)))` may already run as one round
trip. The rule still reports it: the batching holds only for that exact shape, a sequential `await`
in a `for...of` gets none of it, and `findMany` with an `in` list says what is meant.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `receiverPattern` | `string` (regex source) | `'prisma'` | A name in the client chain matching this (case-insensitive) makes it a Prisma client. |
| `clientProperties` | `string[]` | `[]` | Extra property names that expose a Prisma client, e.g. `['client']` for a repository base class. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. |

```js
'noctcore-prisma/no-query-in-iteration': ['error', { clientProperties: ['client'] }]
```

## When not to use it

If your collections are small and bounded by construction everywhere (a fixed list of a handful of
settings keys), the rule reports reads that never grow. Prefer rewriting the few hits over turning it
off: the shape tends to be copied into places where the list does grow.

## Related

- [`findmany-requires-bound`](./findmany-requires-bound.md) catches the read that returns a whole
  table; this rule catches the read repeated once per row.
