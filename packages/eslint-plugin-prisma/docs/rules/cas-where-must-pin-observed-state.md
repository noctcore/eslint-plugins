# `noctcore-prisma/cas-where-must-pin-observed-state`

> Pin the state the code read, or a version, in a compare-and-swap, not a set of from-states.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · ⚙️ Needs options (see Options) · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A state transition written as a compare-and-swap,
`updateMany({ where: { id, state: { in: FROM_STATES } } })`, looks safe and is not. At READ
COMMITTED an UPDATE that blocks on another writer's row lock re-evaluates its `where` against the
row that writer committed. If the new state is also in the set, the update goes through: a
transition the code decided against one state, and audited as leaving it, lands on another. A
cancellation authorised against a pending order can cancel the order a colleague shipped a moment
earlier.

The predicate has to pin the state the code read, or a version it read, so a changed row makes the
update claim nothing and the code can report the conflict.

```ts bad options={"fields":["state"]}
async function cancel(id: string) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  assertMayCancel(order);
  const { count } = await prisma.order.updateMany({
    where: { id, state: { in: ['PENDING', 'PAID'] } },
    data: { state: 'CANCELLED' },
  });
  if (count === 0) throw new ConflictError();
}
```

```ts good options={"fields":["state"]}
async function cancel(id: string) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  assertMayCancel(order);
  const { count } = await prisma.order.updateMany({
    where: { id, state: order.state },
    data: { state: 'CANCELLED' },
  });
  if (count === 0) throw new ConflictError();
}
```

## What it flags

An `updateMany` or `updateManyAndReturn` on a Prisma delegate whose `where` (written out, or bound
to a local first):

- pins one row: a `keyFields` entry (`id` by default) with a single value, not `{ in: [...] }`;
- pins a field listed in `fields` to `{ in: X }`, where X is not a value read in this function: a
  parameter, a module constant, a helper's result (`allowedFromStates(transition)`) or a literal list;
- and pins no `versionFields` entry.

A value counts as read in this function when it is rooted at a local of the function declared from
an awaited call (`const row = await tx.order.findUnique(...)`), directly or through other locals
(`const observed = rows.map((row) => row.state)`).

The transition helper of a state machine is the common shape. It takes the from-set as a parameter,
so every transition that goes through it is decided against one state and written against many:

```ts bad options={"fields":["order.state"]}
function moveIfInState(id: string, fromStates: readonly string[], data: object) {
  return prisma.order.updateMany({
    where: { id, state: { in: [...fromStates] } },
    data,
  });
}
```

```ts good options={"fields":["order.state"]}
function moveIfInState(id: string, observed: { state: string; version: number }, data: object) {
  return prisma.order.updateMany({
    where: { id, state: observed.state, version: observed.version },
    data: { ...data, version: { increment: 1 } },
  });
}
```

## What it does not flag

- **A sweep**: an `updateMany` that pins no single row (`where: { state: { in: OPEN } }`, or
  `id: { in: ids }`) means every row in the set, including a row that moved to another state in it.
- **A where that pins a version** (`versionFields`, `version` by default).
- **A set built from what this function read**: `state: { in: [row.state] }`.
- **An empty set** (`state: { in: [] }`), which matches no row at all.
- **A unique `update`**, which is not a compare-and-swap over a set, and fields not listed in
  `fields`.
- **A where the rule cannot read**: one built by a helper or spread from another object.

The rule is inert until `fields` names the fenced state fields.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `fields` | `string[]` | `[]` | Fenced state fields: `state` on any model, or `order.state` on one model. |
| `versionFields` | `string[]` | `['version']` | Optimistic-lock fields; a where that pins one is fenced to the row as read. |
| `keyFields` | `string[]` | `['id']` | Fields that name one row; a where that pins one to a single value is a single-row compare-and-swap. |
| `receiverPattern` | `string` | `'prisma'` | Regular expression (case-insensitive) a Prisma client's name matches. |
| `clientProperties` | `string[]` | `[]` | Property names that expose a Prisma client without matching `receiverPattern`. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. |

```js
'noctcore-prisma/cas-where-must-pin-observed-state': ['error', {
  fields: ['order.state', 'invoice.status'],
  clientProperties: ['client'],
}],
```

## When not to use it

If your transitions run at SERIALIZABLE and retry on a serialization failure, or your state machine
has no two from-states that lead to the same transition, a from-set is as good as the observed
state.

## Related

- [`read-before-lock-in-transaction`](./read-before-lock-in-transaction.md) reports the read the
  decision is made on when it comes before the lock and no write pins what it read.
