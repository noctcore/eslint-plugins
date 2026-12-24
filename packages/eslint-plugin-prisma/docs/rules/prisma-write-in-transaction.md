# `noctcore-prisma/prisma-write-in-transaction`

> Two or more Prisma writes on one path through a function must run inside a transaction.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Two writes in a row outside a transaction are a partial-failure split-brain: the first commits, the
second throws, and the data is left half-written. Nothing in the type system or a happy-path test
notices.

## What it flags

The Nth Prisma write (default: the second) on one path through a function body that is not in a
transaction. Counting is per innermost function, so writes split across two methods are never added
together. A function is reported once.

A call is a Prisma write when its method is one of Prisma's writes (`create`, `createMany`,
`createManyAndReturn`, `update`, `updateMany`, `updateManyAndReturn`, `upsert`, `delete`,
`deleteMany`) **and** its receiver looks like a Prisma client: a name in the chain matches
`receiverPattern` or is one of `clientProperties`, or the chain's root is one of `txRootNames`.
That second condition keeps `createHash('sha256').update(x)` and `this.cache.delete(k)` quiet.

```ts bad
async function issue(prisma: PrismaClient) {
  await prisma.invoice.create({ data });
  await prisma.ledgerEntry.create({ data: entry }); // reported
}
```

```ts good
async function issue(prisma: PrismaClient) {
  await prisma.$transaction(async (tx) => {
    await tx.invoice.create({ data });
    await tx.ledgerEntry.create({ data: entry });
  });
}
```

## What it does not flag

- A single write in a function, including the one-write-per-method repository idiom
  (`this.client.invoice.create(...)`).
- Writes split across two methods: each function body is counted on its own.
- Write-named calls on something that is not a Prisma client (`createHash('sha256').update(x)`,
  `this.cache.delete(k)`, an SDK's `this.client.messages.create(...)` while `client` is not in
  `clientProperties`).
- Writes in test code, see `allowIn`.

### Writes already in a transaction

Everything written inside one of these calls, interactive callback or array, is atomic:

- `<anything>.$transaction(...)`.
- A function or an array passed to `<prisma-like>.transaction(...)`, a wrapper a project puts around
  `$transaction`. Also through a local `transaction` taken from a Prisma-like object:
  `const { transaction } = prisma`, or `const transaction = prisma.transaction`, with or without a
  cast. "Prisma-like" is the same test as for a write.
- A call to a function named in `transactionFunctions`, for a wrapper with another name.

```ts good
async function move() {
  const { transaction } = prisma;
  await transaction(async (tx) => {
    await tx.order.create({ data });
    await tx.stock.update({ where, data: change });
  });
  await prisma.transaction([prisma.a.deleteMany(), prisma.b.deleteMany()]);
}
```

Writes on a parameter that holds a transaction client commit together, so they are not reported on
their own:

- A parameter typed `Prisma.TransactionClient`, never reassigned and without a default value.
- The first parameter of a callback given to a call whose name ends in `transaction`, in any case,
  such as a project helper `$transaction(prisma, 'name', async (tx) => ...)` or
  `runInTransaction(async (client) => ...)`.
- The parameter of a local, unexported function, when every use of the function in the file is a call
  that passes a transaction client there (the client of a transaction callback, or a typed
  parameter). The function must not reassign the parameter either.

A name alone is not enough. A parameter called `tx` with no such type, callback or calls is an
ordinary client: a caller may pass it the root client.

A write on any other client on the same path still commits alone, so the two are reported.

```ts bad
async function refund(tx: Prisma.TransactionClient, id: string) {
  await tx.refund.create({ data });
  await prisma.order.update({ where: { id }, data: change }); // reported
}
```

```ts good
async function move(tx: Prisma.TransactionClient, id: string) {
  await tx.node.update({ where: { id }, data });
  await tx.node.updateMany({ where, data: shift });
}

async function clear(tx: any, id: string) {
  await tx.item.deleteMany({ where: { id } });
  await tx.list.deleteMany({ where: { id } });
}
await prisma.$transaction((tx) => clear(tx, id));
```

```ts good
async function close(id: string) {
  await $transaction(prisma, 'close', async (tx) => {
    await tx.order.update({ where: { id }, data });
    await tx.stock.update({ where, data: change });
  });
}
```

### Writes that cannot both run

The arms of an `if`, a `switch` and a ternary are not added together, and a branch that returns or
throws does not carry its writes on, unless a `break` can leave the branch first. None of this holds
inside a loop, where both arms can run, on different iterations: there the arms are added up.

```ts good
async function save(id?: string) {
  if (id) {
    return prisma.item.update({ where: { id }, data });
  }
  return prisma.item.create({ data });
}
```

A write that is the last statement of a `try` block, awaited, returned or stored in a variable
(`const row = ...`), is not added to the writes of its `catch`: the `catch` runs only when that write
did not happen. With anything after it in the block, both can run. A destructuring pattern
(`const { id } = ...`) runs after the write and can throw, so that write is added up. So is the write
in a block that declares with `using` or `await using`, because disposal runs last and can throw.
Inside a loop it is added up too, because the `catch` can run on a later iteration.

```ts good
async function deliver(id: string) {
  try {
    await send(id);
    await prisma.job.update({ where: { id }, data: completed });
  } catch (error) {
    await prisma.job.update({ where: { id }, data: failed });
  }
}
```

A write in a branch is still added to one before or after it on the same path, and so are the writes
of two loops. A `finally` and the code after a `try` count from the most writes reached anywhere
inside it, and so does a `catch`, apart from the last write of the block described above.

### Limits

- A helper imported from another file, a class method, a function expression with a name of its own
  (`const clear = async function inner(tx) {}`), or a helper that is exported or passed around as a
  value is not followed: type its client parameter as `Prisma.TransactionClient`.
- A callback passed to `map` or `forEach` is its own function, also inside a loop: its opposite arms
  are not added up, although the callback can run once per item.
- A branch inside a loop that returns or throws is added up too, so an update that returns from the
  loop and a create after the loop are reported, although only one of them runs.
- A typed helper is trusted, even when a caller hands it the root client.
- The first parameter of a callback given to a `...transaction` call is trusted with every chain that
  starts at it (`ctx.prisma.a.create(...)`), also when that chain leads to the root client.
- A call to a function named like a transaction is trusted on its name, whatever it does with the
  callback.
- A method named `transaction` on a Prisma-like object is trusted to open a transaction, and every
  write inside it is taken as part of it, also one on the root client.
- A first write that is harmless on its own, such as deleting expired rows before a create, is
  reported: the rule cannot know that.
- A write in a loop counts once, however often it runs.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `thresholdWrites` | `integer` (>= 2) | `2` | The Nth non-transactional write on one path through a function is reported. |
| `receiverPattern` | `string` (regex source) | `'prisma'` | A name in the receiver chain matching this (case-insensitive) makes it a Prisma client. |
| `clientProperties` | `string[]` | `[]` | Extra property names that expose a Prisma client, e.g. `['client']` for a repository base class with a `get client()`. |
| `txRootNames` | `string[]` | `['tx']` | Root names that count as a Prisma client, e.g. a `tx` passed into a helper. |
| `transactionFunctions` | `string[]` | `[]` | Names of project helpers that open a transaction and pass the client to their callback, e.g. `['withTransaction']`. |
| `allowIn` | `string[]` (globs) | `['**/*.{spec,test,e2e-spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/__tests__/**', '**/__mocks__/**', '**/{test,tests,testing}/**']` | Files that are not checked. Replaces the default list; `[]` checks test code too. |

The default folder globs are matched against the path below the working directory, so a project
checked out inside a folder named `test` is still checked. Globs you set match as they do in other
rules, where a `**/` glob also matches folders above the project.

`clientProperties` is empty by default on purpose: `this.client` is just as often an HTTP or SDK
client (`this.client.messages.create(...)`), and recognising it by name would report that code.

```js
'noctcore-prisma/prisma-write-in-transaction': ['error', { clientProperties: ['client'] }]
```

**In `recommended`:** no, because too few of its reports on real code were problems: writes that
are independent, safe to repeat or undone by hand read the same as writes that must commit together.
Turn it on with `'noctcore-prisma/prisma-write-in-transaction': 'error'`.

## When not to use it

If your writes are independent by design, so that a partial failure leaves nothing wrong, the rule
has nothing to protect.
