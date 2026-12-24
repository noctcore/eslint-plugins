# `noctcore-prisma/no-raw-sql-outside-allowlist`

> Keep raw SQL that can touch a table inside an allowlist, and never use the `*Unsafe` variants.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A tenant-scope client extension dispatches on the query's `model`. A raw query has no model, so it
passes through the extension unscoped: `$queryRaw` reading a tenant table returns every tenant's
rows. The extension cannot parse SQL, so this door can only be guarded statically.

It is not in `recommended`: which files may run raw SQL is a decision of the project (`allowIn`), and an
`*Unsafe` call whose text is fixed or set by the operator is reported like a dangerous one, so too few
of its reports on real code were problems. Turn it on with
`'noctcore-prisma/no-raw-sql-outside-allowlist': 'error'`.

## What it flags

- `$queryRaw` / `$executeRaw` as a **tagged template** whose literal text names a table-touching
  keyword (`FROM`, `INTO`, `UPDATE`, `JOIN`, ...). Interpolated values are bound parameters and are
  not read, so `${fromDate}` is not the keyword `FROM`. A `Prisma.raw` / `Prisma.sql` /
  `Prisma.join` fragment splices text the rule cannot see, so it is reported as unreadable.
- `$queryRaw` / `$executeRaw` in **call form**, `$queryRawTyped`, a bare reference
  (`const run = tx.$executeRaw`) and a destructure (`const { $queryRaw } = client`): the SQL text is
  not readable at the call site.
- `$queryRawUnsafe` / `$executeRawUnsafe` **everywhere, allowlist or not**: they take a string, so
  they are an injection sink as well as a tenant escape.

```ts bad reports=4
const rows = await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "accountId" = ${accountId}`;
await tx.$queryRaw(Prisma.sql`SELECT 1`);
await tx.$queryRaw`SELECT ${Prisma.raw(columns)}`;
await prisma.$executeRawUnsafe(`DELETE FROM "Invoice" WHERE id = ${id}`);
```

```ts good
// touches no table
await prisma.$queryRaw`SELECT 1`;
await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;

// a model query through the scoped client
const rows = await prisma.invoice.findMany({ where: { accountId } });
```

## What it does not flag

- A tagged template whose literal text names no table keyword (`SELECT 1`,
  `SELECT pg_advisory_xact_lock(${lockKey})`). `pg_advisory_xact_lock` does not match `LOCK`:
  keywords match as whole words, and `_` is a word character.
- A keyword inside an interpolated value: `${fromDate}` is a bound parameter, not the text `FROM`.
- A raw method that a test only uses as a mock, in any file: the object of a `.mock` or `.mockXxx`
  property (`db.$executeRaw.mockResolvedValueOnce(0)`, `db.$queryRawUnsafe.mock.calls`), or an
  argument of `expect`, `vi.mocked` or `jest.mocked`, through TypeScript casts too. A call that runs
  the method is still reported, such as `expect(await db.$queryRawUnsafe(sql))`. So is running the
  result of `vi.mocked` or `jest.mocked`, which only changes the type: calling it, using it as a
  template tag, or taking its `call`, `apply` or `bind`. What happens to that result after it is
  saved to a variable or passed on is not followed. A raw method itself that is saved to a variable,
  destructured or passed to any other function is still reported.
- Any raw SQL in an `allowIn` file, except the `*Unsafe` variants. Allowlisted files skip
  everything except the `*Unsafe` report.

The carve-out is a floor, not a proof: a tableless statement can still call a SQL function that
reads a table. That is a reviewed-code problem; the rule exists so the obvious
`SELECT ... FROM "Invoice"` cannot land silently.

### The search path and advisory locks

`*Unsafe` calls are reported whatever their text says, so these two are reported on purpose. Both
have a tagged-template form that the rule accepts. `SET` takes no bound parameters, but
`set_config` does:

```ts good
await tx.$executeRaw`SELECT set_config('search_path', quote_ident(${schema}), false)`;
await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;
```

Keep `quote_ident`. `set_config` reads its value as a list of schema names, where an unquoted name is
folded to lower case and a comma starts the next schema, while `SET search_path TO "MySchema"` keeps
the name as written. Pass `true` as the last argument for `SET LOCAL`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | `['**/prisma/seed.ts', '**/*.seed.ts', '**/prisma/migrations/**', '**/*.isolation.spec.ts']` | Files allowed to run any raw SQL except the `*Unsafe` variants. Replaces the default list. |
| `allowedFiles` | `string[]` | (none) | Deprecated alias of `allowIn`, kept through 1.x. When both are set, their globs are combined. |
| `tableKeywords` | `string[]` | `['FROM', 'INTO', 'UPDATE', 'JOIN', 'TABLE', 'DELETE', 'MERGE', 'COPY', 'TRUNCATE', 'LOCK', 'ALTER', 'DROP']` | Whole-word, case-insensitive keywords that mark a literal chunk as table-touching. |

Globs match the absolute path and the cwd- and workspace-root-relative paths, as described in
[`no-unscoped-prisma-outside-allowlist`](./no-unscoped-prisma-outside-allowlist.md#options).

The rule keys on Prisma's `$`-prefixed raw method names rather than on the receiver, so it takes no
receiver options.

```js
'noctcore-prisma/no-raw-sql-outside-allowlist': ['error', {
  allowIn: ['**/prisma/seed.ts', '**/prisma/migrations/**', 'src/reports/**/*.sql.ts'],
}],
```

## When not to use it

If your app is single-tenant and raw SQL is reviewed by other means, the `*Unsafe` half is still
worth keeping; consider enabling the rule with a wide `allowIn` instead of turning it off.
