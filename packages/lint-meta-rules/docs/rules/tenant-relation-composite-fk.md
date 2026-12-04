# `tenant-relation-composite-fk`

> Every Prisma relation between two tenant-bearing models keys on the tenant column too, so a nested
> include or connect cannot cross tenants.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createTenantRelationCompositeFkRule` from `@noctcore/lint-meta-rules/prisma` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `prisma` entry point:

```ts
import { createTenantRelationCompositeFkRule } from '@noctcore/lint-meta-rules/prisma';
```

## Why

A tenant scope applied to the root of a query (a client extension that injects `tenantId`, a
repository filter) does nothing for what hangs under it. A nested `include`, `select` or `connect`
follows the foreign key wherever it points. That is safe only when every relation from one
tenant-bearing model to another is a composite key, so the database itself refuses a child and a
parent that belong to different tenants:

```prisma
// bad: the key names the employee alone
model Contract {
  id         String   @id
  tenantId   String
  employeeId String
  employee   Employee @relation(fields: [employeeId], references: [id])
}
```

```prisma
// good: the tenant is part of the key on both sides
model Contract {
  id         String   @id
  tenantId   String
  employeeId String
  employee   Employee @relation(fields: [tenantId, employeeId], references: [tenantId, id])
}

model Employee {
  id       String @id
  tenantId String

  @@unique([tenantId, id])
}
```

The bad shape migrates, passes every test written with single-tenant fixtures, and lets
`contract.findMany({ include: { employee: true } })` return another tenant's employee once a row
points across.

## What it flags

- A relation that holds the foreign key (`@relation(fields: [...], references: [...])`) from a
  model that declares `tenantField` to another model that declares it, where `tenantField` is not in
  both `fields` and `references` at the same position. One field per finding, with its file and line.
- A waiver that matches no such relation any more (the relation is gone, renamed or composite now):
  a stale waiver pre-approves the next relation of that shape.
- A waiver with an empty reason.
- An unreadable schema, never read as "no relation".

## What it does not flag

- A relation into or out of a model that does not declare `tenantField` (the tenant root itself, a
  global catalog table).
- The back side of a relation (the list or optional field with no `fields:`): the key lives on the
  other side, which is checked.
- A relation a waiver covers.
- Whether the target has the `@@unique([tenantId, id])` the composite key needs: Prisma refuses the
  schema without it.

## Options

```ts
createTenantRelationCompositeFkRule(options?: TenantRelationCompositeFkOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` | `'tenant-relation-composite-fk'` | Rule id. |
| `schemaPath` | `string` | `'prisma/schema.prisma'` | The schema: a `.prisma` file, or a folder whose `.prisma` files are read together, so a relation may point into another file. |
| `tenantField` | `string` | `'tenantId'` | The tenant column, by exact name. |
| `waivers` | `{ model?, field?, target, reason }[]` | `[]` | Relations that are single-column on purpose. `target` is required; leave `model` or `field` out to cover every model or every relation into `target`. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

### Worked example: a nullable tenant on the user model

A `User` whose `tenantId` is nullable (a platform account has none) cannot be referenced by a
composite key, and every actor column into it is `onDelete: SetNull`, which Postgres cannot apply to
one column of a composite key:

```ts
createTenantRelationCompositeFkRule({
  schemaPath: 'packages/database/prisma/schema',
  waivers: [
    {
      target: 'User',
      reason:
        'User.tenantId is nullable and every actor column into it is SetNull, so no composite key fits; the scoped read of the child row bounds a nested read into User.',
    },
  ],
});
```

## When not to use it

A project whose tenants live in separate databases or schemas, or that keys every model on a
globally unique id it checks elsewhere, has no shared table for a key to cross.

## Related

- [`tenant-model-registry-parity`](./tenant-model-registry-parity.md) reads the same schema to keep
  the scope registry complete.
- [`rls-policy-coverage`](./rls-policy-coverage.md) holds the database-side boundary.
