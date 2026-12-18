# `noctcore-prisma/create-after-find-needs-unique-mapping`

> Map the unique violation around a create that follows a find on the same model.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

"Find it, and create it if it is not there" is a race. A read takes no lock, so two callers both
find nothing and both create. The unique index lets one through and fails the other with Prisma's
`P2002`, which reaches the client as a 500 unless the code that creates maps it to what it meant: a
conflict, or the row the winner created. Wrapping both in one transaction does not help, because a
read locks nothing even inside one.

```ts bad
async function addTag(name: string) {
  const existing = await prisma.tag.findUnique({ where: { name } });
  if (existing) return existing;
  return prisma.tag.create({ data: { name } });
}
```

```ts good
async function addTag(name: string) {
  const existing = await prisma.tag.findUnique({ where: { name } });
  if (existing) return existing;
  try {
    return await prisma.tag.create({ data: { name } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.tag.findUniqueOrThrow({ where: { name } });
    }
    throw error;
  }
}
```

The find stays: it answers the common case without a failed insert. The catch answers the race.

## What it flags

A Prisma `create`, `createMany` or `createManyAndReturn` paired with an earlier `findUnique` or
`findFirst` on the same model in the same function. The two pair when:

- **the create could collide with what the find looked up**: a top-level field of the find's
  `where` (for a compound unique selector such as `teamId_userId: { teamId, userId }`, a field
  inside it) is also a top-level field of the create's `data` (of any row, for `createMany`). A
  `where` or `data` the rule cannot read as a literal object, one that spreads another object, or
  `data` with a nested relation write (a field whose object names `connect`, `connectOrCreate`,
  `create`, `createMany` or `upsert`, as in `user: { connect: { id: userId } }`, which sets the
  relation's key without naming it), pairs with anything. Any other object value, such as a Json
  column or a scalar list `{ set: [...] }`, pairs by its field name like a plain value;
- **both can run in one call**: they are not in the two arms of one `if`, `?:` or `switch` (cases
  that do not fall through), and the find is not in an arm that ends in `return` or `throw` (directly or in a
  trailing block) before the create.

A pair is reported unless the create sits:

- in the `try` block of a `try` whose `catch` checks the violation: the string `'P2002'`, or any
  name listed in `uniqueViolationHelpers` (a function such as `isUniqueViolation(error)`, or a class
  for `error instanceof UniqueViolationError`), or
- before a `.catch(...)` whose handler does the same.

"The same function" looks through a `$transaction` callback to the method that opens it, so a find
and a create in one transaction are reported, and a `try` around the whole `$transaction(...)` call
counts as mapping it:

```ts bad
class InvitationService {
  async invite(email: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.invitation.findFirst({ where: { email } });
      if (existing) throw new ConflictError();
      return tx.invitation.create({ data: { email } });
    });
  }
}
```

```ts good
class InvitationService {
  async invite(email: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.invitation.findFirst({ where: { email } });
        if (existing) throw new ConflictError();
        return tx.invitation.create({ data: { email } });
      });
    } catch (error) {
      if (error.code === 'P2002') throw new ConflictError();
      throw error;
    }
  }
}
```

## What it does not flag

- **A find and a create on different models**: reading the user before creating a session.
- **A find whose fields the create does not write**: a parent read by `id` and a child created with
  `parentId` cannot collide on the lookup.
- **`findUniqueOrThrow` and `findFirstOrThrow`**: they look up a row that must exist (a template to
  copy), not whether one exists.
- **A find and a create that cannot both run**: in the two arms of one `if`, `?:` or `switch`, or
  with the find in an early branch that returns.
- **An `upsert`**, which is the atomic form of find-then-create.
- **`createMany({ ..., skipDuplicates: true })`**, which never raises the violation, written out
  or bound to a local first.
- **A create before the find** in the source (a loop that creates on a later turn what an
  earlier turn found is not seen), and **a find and a create in different functions**. The rule is
  intra-function by design, so a find in a service with the create in a repository is not seen. A
  named helper declared inside a function is its own function.
- **A model listed in `ignoreModels`**, for a model with no unique key to race on (an append-only
  log that reads its last row).

A `catch` that does not check the violation (it logs and rethrows), a `try` around the find only,
and a check in a `finally` block do not count.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `uniqueViolationHelpers` | `string[]` | `[]` | Function or class names whose presence in a `catch` (or `.catch` handler) maps the violation. The `'P2002'` literal always does. |
| `ignoreModels` | `string[]` | `[]` | Models whose find-then-create is not reported. |
| `receiverPattern` | `string` | `'prisma'` | Regular expression (case-insensitive) a Prisma client's name matches. |
| `clientProperties` | `string[]` | `[]` | Property names that expose a Prisma client without matching `receiverPattern`. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. A `$transaction` callback's own parameter always is. |

```js
'noctcore-prisma/create-after-find-needs-unique-mapping': ['error', {
  uniqueViolationHelpers: ['isUniqueViolation', 'UniqueViolationError'],
  ignoreModels: ['auditLog'],
}],
```

## When not to use it

If your creates are idempotent by construction (`upsert` everywhere, or a database default that
cannot collide) and a model without a unique key is the norm rather than the exception, the rule
will mostly ask for `ignoreModels`.

## Related

- [`read-before-lock-in-transaction`](./read-before-lock-in-transaction.md) is the update side of
  the same race: a row read before the lock and written back.
