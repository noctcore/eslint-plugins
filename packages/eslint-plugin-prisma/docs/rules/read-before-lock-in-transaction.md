# `noctcore-prisma/read-before-lock-in-transaction`

> Take the lock before the read a transaction decides on, or pin a version in the write.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · ⚙️ Needs options (see Options) · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

At READ COMMITTED, a row read inside a transaction is a snapshot of the last commit, not a claim on
the row. Two transactions that each read the row, decide something from its fields and write both
commit. When the write carries a read value forward, one update is lost. When the decision is an
invariant over two columns ("an account keeps an email or a phone number") and each transaction
changes one of them, both pass the check against the other's old value and together break it
(write skew).

The cure is ordering: take the lock the code serialises on before the read, or read the row again
under it. Where a lock is not wanted, a version or the observed value pinned in the write's `where`
makes the write miss a changed row.

```ts bad options={"lockFunctions":["lockAccount"]}
await prisma.$transaction(async (tx) => {
  const account = await tx.account.findUniqueOrThrow({ where: { id } });
  await this.lockAccount(id, tx);
  await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
});
```

```ts good options={"lockFunctions":["lockAccount"]}
await prisma.$transaction(async (tx) => {
  await this.lockAccount(id, tx);
  const account = await tx.account.findUniqueOrThrow({ where: { id } });
  await tx.account.update({ where: { id }, data: { balance: account.balance - amount } });
});
```

## What it flags

Inside one interactive transaction callback (a function passed to `<anything>.$transaction(...)`
or to a `transactionFunctions` wrapper), a row read bound to a local:

- a Prisma `findUnique`, `findUniqueOrThrow`, `findFirst` or `findFirstOrThrow`, on the callback's
  own client parameter or a receiver the receiver options describe, or
- a call to a `readFunctions` helper (`this.repository.findOrderById(id, tx)`),

reported when all three hold:

1. **No lock comes before it** in the callback: no call to a `lockFunctions` entry, and no raw SQL
   that locks (`FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `FOR KEY SHARE`,
   `pg_advisory_xact_lock`) through `$queryRaw` or `$executeRaw`, written inline or held in a local
   first (``const lockSql = Prisma.sql`... FOR UPDATE`; await tx.$queryRaw(lockSql)``). A helper
   listed in both `readFunctions` and `lockFunctions` (a `findForUpdate`) is a locked read.
2. **A field of the row reaches a later write or guard**, directly (`row.balance`, a destructured
   field) or through a local declared from one (`const quantity = input.quantity ?? row.quantity`).
   A write is a Prisma write or a `writeFunctions` helper; a guard is a call whose name matches
   `guardPattern` (`assertInStock(quantity, stock)`) or an `if` with a branch, either one, that
   throws.
3. **No later write pins a version or the observed state**: none has a `versionFields` key in its
   `where` or is handed `row.version`, and none on the same model pins a field of the row in its
   `where` (`where: { id, status: row.status }`).

A read whose fields are checked first and locked after is the classic shape. The guard runs on the
row as it was before the lock was granted:

```ts bad options={"lockFunctions":["lockAccount"],"readFunctions":["findOrderById"],"writeFunctions":["updateOrder"]}
await this.prisma.$transaction(async (tx) => {
  const existing = await this.repository.findOrderById(orderId, tx);
  if (!existing) throw new NotFoundError();
  await this.lockAccount(existing.accountId, tx);
  const quantity = input.quantity ?? existing.quantity;
  this.assertInStock(quantity, existing.reserved);
  await this.repository.updateOrder(orderId, { quantity }, tx);
});
```

```ts good options={"lockFunctions":["lockAccount"],"readFunctions":["findOrderById"],"writeFunctions":["updateOrder"]}
await this.prisma.$transaction(async (tx) => {
  // This first read only names whose lock to take.
  const located = await this.repository.findOrderById(orderId, tx);
  if (!located) throw new NotFoundError();
  await this.lockAccount(located.accountId, tx);
  // Every decision runs on the re-read under the lock.
  const existing = await this.repository.findOrderById(orderId, tx);
  if (!existing) throw new NotFoundError();
  const quantity = input.quantity ?? existing.quantity;
  this.assertInStock(quantity, existing.reserved);
  await this.repository.updateOrder(orderId, { quantity }, tx);
});
```

An invariant over two columns, checked on an unlocked read:

```ts bad options={"lockFunctions":["lockAccount"]}
await this.prisma.$transaction(async (tx) => {
  const existing = await tx.account.findUniqueOrThrow({ where: { id } });
  const keepsEmail = input.email === undefined ? existing.email !== null : input.email !== null;
  const phone = input.phone === undefined ? existing.phone : input.phone;
  if (!keepsEmail && phone === null) {
    throw new ValidationError('An account needs an email or a phone number.');
  }
  await tx.account.update({ where: { id }, data: input });
});
```

```ts good options={"lockFunctions":["lockAccount"]}
await this.prisma.$transaction(async (tx) => {
  await this.lockAccount(id, tx);
  const existing = await tx.account.findUniqueOrThrow({ where: { id } });
  const keepsEmail = input.email === undefined ? existing.email !== null : input.email !== null;
  const phone = input.phone === undefined ? existing.phone : input.phone;
  if (!keepsEmail && phone === null) {
    throw new ValidationError('An account needs an email or a phone number.');
  }
  await tx.account.update({ where: { id }, data: input });
});
```

A version pinned in the write is the other fix, when the code would rather retry than wait:

```ts good options={"lockFunctions":["lockAccount"]}
await prisma.$transaction(async (tx) => {
  const account = await tx.account.findUniqueOrThrow({ where: { id } });
  const { count } = await tx.account.updateMany({
    where: { id, version: account.version },
    data: { balance: account.balance - amount, version: { increment: 1 } },
  });
  if (count === 0) throw new ConflictError();
});
```

A soft-delete check reads a field, so `if (!row || row.deletedAt) throw ...` before an unlocked
write is reported: a concurrent delete can land between the check and the write.

## What it does not flag

- **A read after the lock**, including a re-read of a row that was first read only to find the
  lock key.
- **An existence check** (`if (!row) throw ...`) and **a key read**: a field listed in `keyFields`
  (`id` by default) does not go stale, so `where: { id: row.id }` is not a decision.
- **A computed member** (`row[key]`): the rule cannot tell which field it reads.
- **Fields that reach neither a write nor a guard**: a value that is only returned or logged.
- **A write that pins a version or the observed state**, as above.
- **A read inside a callback nested in the transaction** (`ids.map(async (id) => ...)`), and a
  transaction opened through a wrapper not listed in `transactionFunctions`.
- **Reads and writes through helpers the options do not name.** A repository method is a read
  only when it is in `readFunctions` and a write only when it is in `writeFunctions`.
- **A lock taken by the caller.** Only the callback's own body is read; a method that receives the
  transaction client as a parameter is not a callback and is not checked.
- **A raw lock the rule cannot read**: SQL built by a helper call or passed as a parameter is not
  recognised; list the helper in `lockFunctions`.

The rule does not know which row a lock protects: a lock on any key before the read counts.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `lockFunctions` | `string[]` | `[]` | Function or method names whose call takes the lock the transaction serialises on (`lockAccount`). Raw-SQL locks count without it. |
| `readFunctions` | `string[]` | `[]` | Project helpers that read and return one row, treated like a Prisma `findUnique`. |
| `writeFunctions` | `string[]` | `[]` | Project helpers that write, treated like a Prisma write. |
| `transactionFunctions` | `string[]` | `[]` | Helpers that open an interactive transaction and pass the client to their callback. |
| `guardPattern` | `string` | `'^assert'` | Regular expression a guard function's name matches. An invalid one stops the lint with an error naming it. |
| `keyFields` | `string[]` | `['id']` | Fields that never change once the row exists; reading them is not a decision. |
| `versionFields` | `string[]` | `['version']` | Optimistic-lock fields; a write that pins one fails on a changed row. |
| `receiverPattern` | `string` | `'prisma'` | Regular expression (case-insensitive) a Prisma client's name matches. |
| `clientProperties` | `string[]` | `[]` | Property names that expose a Prisma client without matching `receiverPattern`. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. The callback's own first parameter always is. |

```js
'noctcore-prisma/read-before-lock-in-transaction': ['error', {
  lockFunctions: ['lockAccount', 'lockOrder'],
  readFunctions: ['findOrderById', 'findAccountById'],
  writeFunctions: ['updateOrder', 'updateAccount'],
  transactionFunctions: ['withTransaction'],
  keyFields: ['id', 'accountId'],
}],
```

The rule needs `lockFunctions` to know the project's locks. Without it, only raw-SQL locks count,
and every read that a helper locks is reported. A foreign key that is never reassigned belongs in
`keyFields`, so reading it is not taken for a decision.

## When not to use it

If your transactions run at SERIALIZABLE and retry on a serialization failure, the database already
refuses the interleavings this rule looks for. If you never decide inside an interactive
transaction, there is nothing for it to read.

## Related

- [`cas-where-must-pin-observed-state`](./cas-where-must-pin-observed-state.md) checks the
  compare-and-swap itself: a `where` that pins a set of states is not the state the code read.
- [`create-after-find-needs-unique-mapping`](./create-after-find-needs-unique-mapping.md) is the
  insert side of the same race: two transactions both find nothing and both create.
