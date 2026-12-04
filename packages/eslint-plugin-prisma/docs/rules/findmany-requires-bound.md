# `noctcore-prisma/findmany-requires-bound`

> A `findMany` needs a `take` or a parent id in its `where`, so the table's size cannot decide how
> many rows it returns.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A `findMany` with no `take` returns every row its `where` matches, and how many that is gets decided
by production data, not by the code. A list that held 40 rows when it was written holds 400,000 a
year later, and the endpoint that loads it into memory slows down, then runs out of memory. Nothing
in the types or the tests changes when that happens.

```ts bad
const invoices = await prisma.invoice.findMany({ where: { status: 'OPEN' } });
```

```ts good
const invoices = await prisma.invoice.findMany({
  where: { status: 'OPEN' },
  take: 50,
  cursor,
  orderBy: { id: 'asc' },
});
```

## What it flags

A `findMany` on a Prisma client whose argument object carries neither of these bounds:

- **`take`**, with any value;
- **a parent id in the `where`**: a scalar equality (a value, `{ equals: value }`, an awaited value,
  or a `??`, `||` or `? :` whose every arm is one of those) on a field whose name matches `boundFieldPatterns` (default: `id`, and any name ending in `Id`), at the top
  level of the `where` or under `AND`. `{ invoiceId }` returns one invoice's lines, which is as many
  as the invoice has, not as many as the table has.

A missing argument object reads the whole table and is reported. These are not bounds and are
reported:

- an `in` list: it is as long as the caller made it;
- `OR` and `NOT`: one unbounded branch unbounds the read;
- a `null` id (`{ parentId: null }` is every root row) and any other operator on an id field
  (`{ customerId: { not: id } }`);
- a relation filter (`{ invoice: { customerId } }`): the rule does not read into relations;
- a field listed in `nonBoundingFields`, such as a tenant column every row of a tenant shares.

```ts bad reports=3
await prisma.invoice.findMany();
await prisma.invoice.findMany({ where: { customerId: { in: customerIds } } });
await prisma.category.findMany({ where: { OR: [{ parentId: a }, { parentId: b }] } });
```

```ts good
await prisma.invoice.findMany({ take: 100 });
await prisma.invoice.findMany({ where: { customerId: { in: customerIds } }, take: 100 });
await prisma.category.findMany({ where: { parentId: a } });
```

One hop of binding resolution is done, so `const where = { customerId }` then
`findMany({ where })` is read, as is a spread that resolves to an object literal.

## What it does not flag

- **Opaque input.** An argument object, a `where` or a spread that does not resolve to an object
  literal in one hop (`findMany(buildArgs())`, `findMany({ ...this.page, where })`) may carry the
  bound, and the rule does not guess.
- **Other methods.** `findFirst` returns one row, and `count` and `aggregate` return one number.
- **Which fields really are foreign keys.** The rule has no schema, so `boundFieldPatterns` is a name
  heuristic. A field that ends in `Id` but is not a parent key (an external reference shared by many
  rows) counts as a bound unless it is listed in `nonBoundingFields`, and a parent key named some
  other way (`invoice_id`, `ownerKey`) is not a bound until a pattern matches it.
- **How large a parent's children grow.** `{ customerId }` is a bound because it scales with one
  customer, not with the table. A customer with a million invoices still loads a million rows; the
  rule does not know that.
- **A deliberate whole-table read**, when its file is in `allowIn` or its function in
  `allowInFunctions`. A small reference table or a nightly full scan is a legitimate whole-table
  read, and the exemption is written down in the config, never as an inline comment.

```ts good reconfigured options={"allowInFunctions":[{"files":["**/src/example.ts"],"functions":["listAllRegions"]}]}
class RegionRepository {
  listAllRegions() {
    return prisma.region.findMany({ orderBy: { name: 'asc' } });
  }
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `boundFieldPatterns` | `string[]` (regex sources) | `['^id$', 'Id$']` | A scalar equality on a field matching one of these (case-sensitive) bounds the read. Setting it replaces the default. |
| `nonBoundingFields` | `string[]` | `[]` | Field names that match a pattern but do not bound a read, e.g. `['tenantId']`. |
| `allowIn` | `string[]` (globs) | `[]` | Files whose `findMany` calls are deliberate whole-table reads. |
| `allowInFunctions` | `{ files: string[]; functions: string[] }[]` | `[]` | Functions whose own `findMany` calls are deliberate whole-table reads, in the files their globs match. |
| `receiverPattern` | `string` (regex source) | `'prisma'` | A name in the client chain matching this (case-insensitive) makes it a Prisma client. |
| `clientProperties` | `string[]` | `[]` | Extra property names that expose a Prisma client, e.g. `['client']`. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. |

Prefer `allowInFunctions` to `allowIn`: `allowIn` exempts the whole file, so a list query beside the
deliberate one can later drop its `take` without the rule noticing. A call belongs to its nearest
named enclosing function (a class method, a function declaration, or a function bound to a variable
or an object key); anonymous callbacks are looked through.

If your tenant column is spelled in the `where` (rather than injected by a client extension), list
it in `nonBoundingFields`: a tenant-wide list is exactly the read that grows.

```js
'noctcore-prisma/findmany-requires-bound': ['error', {
  clientProperties: ['client'],
  nonBoundingFields: ['tenantId'],
  allowIn: ['**/jobs/full-scan.ts'],
  allowInFunctions: [{ files: ['**/region.repository.ts'], functions: ['listAllRegions'] }],
}],
```

## When not to use it

If most of your tables are small and stay small (an internal tool over a fixed data set), the
exemptions will outnumber the findings. Turn it on for the services that read user-generated data.

## Related

- [`no-query-in-iteration`](./no-query-in-iteration.md) catches a read repeated once per row; this
  rule catches the single read that returns the whole table.
