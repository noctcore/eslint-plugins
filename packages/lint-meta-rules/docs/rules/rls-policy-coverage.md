# `rls-policy-coverage`

> Every tenant-scoped table is bound by row-level security in the migrations, or the reason it is
> not is on the record.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createRlsPolicyCoverageRule` from `@noctcore/lint-meta-rules/prisma` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `prisma` entry point:

```ts
import { createRlsPolicyCoverageRule } from '@noctcore/lint-meta-rules/prisma';
```

## Why

Postgres row-level security is the tenant boundary under the application's own scope, and it only
holds for a table somebody remembered to give a policy. A migration that adds a tenant-scoped table
without one migrates cleanly, passes every single-tenant test, and leaves the table readable across
every tenant the moment a query slips past the application layer. A spec that proves the policies
lists the tables it knows, so it stays green too.

So the rule replays the migrations in order and holds every model it is told about to one of three
states:

- **covered**: its table ends with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY` and a
  permissive policy for reads (`FOR ALL` or `FOR SELECT`) whose `USING` expression, and `WITH
  CHECK` if it has one, binds to the tenant predicate (see below). An `AS RESTRICTIVE` policy never
  covers: with no permissive policy beside it, Postgres denies every row;
- **exempt**: listed in `exempt` with the reason it needs none;
- **pending**: listed in `pending` with the issue that will give it one.

```sql
-- bad: the table ships with no policy, and no map entry says why
CREATE TABLE "Invoice" ("id" TEXT NOT NULL, "tenantId" TEXT NOT NULL);
```

```sql
-- good
CREATE TABLE "Invoice" ("id" TEXT NOT NULL, "tenantId" TEXT NOT NULL);
ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "Invoice_tenant_isolation" ON "Invoice" FOR ALL
  USING ("tenantId" = current_setting('app.tenant_id'))
  WITH CHECK ("tenantId" = current_setting('app.tenant_id'));
```

## What it flags

1. **A held model that is not covered**, naming what its table lacks after every migration
   (ENABLE, FORCE, a read policy matching the predicate, or one named `tenantPolicyName`). The fold
   is ordered, so a later `DISABLE`, `NO FORCE`, `DROP POLICY`, `DROP TABLE` or an `ALTER POLICY`
   that rewrites the predicate away counts; a renamed table or policy carries its state.
2. **A policy that skips the tenant predicate** on any table, unless `openPolicies` lists it.
   Postgres ORs the permissive policies of a command, so one open policy widens every tenant policy
   on the table. A policy is open when any expression it has fails to bind: `USING (true) WITH
   CHECK (tenant check)` is open, and so is `USING (tenant check OR true)`. An `AS RESTRICTIVE`
   policy is never open: Postgres ANDs it with the permissive ones, so it can only narrow access.
3. **An `openPolicies` entry for a command other than INSERT**, or one naming a policy no migration
   leaves.
4. **A map entry that describes the wrong world**: a model in `exempt` or `pending` whose table the
   migrations do bind; a model in both maps; an entry for a model the schema does not have; a reason
   shorter than `minReasonLength`; a `pending` entry with no issue, or one that does not match
   `issuePattern`; a `models` entry that names no model.

It **fails closed**: an unreadable schema, a migration file the glob finds but that cannot be read, a
migration with a string, quoted identifier, comment or dollar quote that never closes, a statement
that touches row-level security in a form the rule cannot read, or a `tenantPredicate` that does
not compile is a violation, never a pass.

Statements inside a `DO` body (written `$$...$$`, `'...'` or `E'...'`) are read, but never applied:
whether one runs depends on the block's `IF`s and loops. Every statement there that touches
row-level security is reported as unreadable, and so is a `DROP TABLE` or table rename there that
names a tracked table (a held or tenant-bearing model's table) or a table the rule cannot name; one
that only drops a table no model maps to (`DROP TABLE legacy`) passes. An `E'...'` body is
unescaped as Postgres does it, so an escaped line break (`\n`, `\012`, `\x0a`, `\r`) ends a `--`
comment there.

The finding is per migration file, and `exempt` does not silence it. To clear it:

- **The migration is not applied yet:** write the statements as plain SQL instead of a `DO` block.
- **The migration is applied** (its checksum is recorded, so it cannot be edited): list its path in
  `acknowledgedMigrations` with the reason, such as an idempotent
  `IF NOT EXISTS (SELECT ... FROM pg_policies ...) THEN CREATE POLICY ...` block. The statements in
  it are still not applied, so the tables it touches still need coverage from plain statements in
  another migration, or an `exempt` or `pending` entry. A file that does not lex at all is never
  silenced, and an entry whose file has nothing unreadable left is reported as stale.

### What "binds to the tenant" proves

Each expression of a policy (`USING`, `WITH CHECK`) is read on its own, with comments removed. It
binds when the predicate matches in code (a match inside a string literal, such as
`note <> 'current_setting('`, is text and does not count) on every branch of its top-level `OR`.
`USING (tid = f() OR owner = f())` binds; `USING (tid = f() OR true)` does not. An `OR` nested
inside parentheses or under `AND` is not split, so `USING (tid = f() AND (a OR b))` binds. This
proves the predicate is called on every top-level path, not what it is compared with.

## What it does not flag

- Keywords in a comment, a string literal, a quoted identifier or a function body: the SQL is read
  through a small Postgres lexer that blanks those, keeping offsets, so a comment that says
  `ENABLE ROW LEVEL SECURITY` is not a statement.
- A model outside the held set: with the default `models: 'tenant'`, a model that does not carry
  every `tenantFields` entry.
- Whether a policy's expression is right beyond the shape above. It reads that the predicate is
  called on every top-level `OR` branch, not what it is compared with or what a nested `OR`, a
  `CASE` or a function does; prove the isolation against a real database as well.
- Whether a `pending` issue is still open: the rule runs offline, so a pending entry is a promise a
  reviewer looks up. Keep the map short.
- SQL run through `EXECUTE` or inside a function body the migration creates and calls.

## Options

```ts
createRlsPolicyCoverageRule(options?: RlsPolicyCoverageOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` | `'rls-policy-coverage'` | Rule id. |
| `schemaPath` | `string` | `'prisma/schema.prisma'` | The schema: a `.prisma` file, or a folder whose `.prisma` files are read together. |
| `migrationsGlob` | `string` | `'prisma/migrations/*/migration.sql'` | The migration files, replayed in path order. |
| `models` | `'tenant' \| 'all' \| string[]` | `'tenant'` | Which models must be covered: those carrying `tenantFields`, every model, or the named ones. |
| `tenantFields` | `string[]` | `['tenantId']` | Columns that make a model tenant-bearing, exact names or patterns (`*TenantId`); a model must match every entry. |
| `tenantPredicate` | `string` | `'current_setting\\s*\\('` | Regular expression each expression of a policy (comments removed) must match, in code and on every top-level `OR` branch, to count as bound to the tenant. |
| `tenantPolicyName` | `string` | none | When set, the covering read policy must have this name; `{table}` is replaced by the table name. |
| `exempt` | `Record<string, string>` | `{}` | Model to the reason it needs no policy. |
| `pending` | `Record<string, { issue: string; reason: string }>` | `{}` | Model to the issue that will add its policy, and why it has none yet. |
| `issuePattern` | `string` | none (any non-empty text) | Regular expression every `pending` issue must match, such as `^#\d+$`. |
| `openPolicies` | `Record<string, string>` | `{}` | INSERT policy to the reason it may skip the tenant predicate. |
| `acknowledgedMigrations` | `Record<string, string>` | `{}` | Migration path (as the glob returns it) to the reason its unreadable `DO` body statements are accepted. Silences that file's unreadable findings only; nothing in the body is applied. |
| `minReasonLength` | `number` | `20` | Shortest reason accepted in `exempt`, `pending`, `openPolicies` and `acknowledgedMigrations`. |
| `registryFile` | `string` | `schemaPath` | Path reported for map problems: where a maintainer edits the maps. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

Map keys are Prisma model names (`Invoice`). The table is the model's `@@map` name when it has one.
Table and policy names are compared the way Postgres resolves them: a quoted name keeps its case, an
unquoted one folds to lower case.

### Worked example: a project with its own tenant function

A project that binds rows with a `"app_current_tenant_id"()` SQL function, holds every model (not
only those with a tenant column) and keeps the maps in a registry module:

```ts
import { createRlsPolicyCoverageRule } from '@noctcore/lint-meta-rules/prisma';

import { RLS_EXEMPT, RLS_OPEN_POLICIES, RLS_PENDING } from '../config/rls-registry';

createRlsPolicyCoverageRule({
  schemaPath: 'packages/database/prisma/schema',
  migrationsGlob: 'packages/database/prisma/migrations/*/migration.sql',
  models: 'all',
  tenantPredicate: '"app_current_tenant_id"\\s*\\(',
  exempt: RLS_EXEMPT,
  pending: RLS_PENDING,
  openPolicies: RLS_OPEN_POLICIES,
  minReasonLength: 40,
  registryFile: 'config/rls-registry.ts',
});
```

## When not to use it

A project that does not use Postgres row-level security, or that creates its policies outside the
migrations the rule can read (a separate bootstrap script, a managed console), has nothing for the
rule to replay.

## Related

- [`tenant-model-registry-parity`](./tenant-model-registry-parity.md) holds the application-side
  scope registry to the same schema; this rule holds the database side.
- [`tenant-relation-composite-fk`](./tenant-relation-composite-fk.md) keeps nested reads from
  crossing tenants through a foreign key.
