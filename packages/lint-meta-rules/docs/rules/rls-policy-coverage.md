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

Statements inside a `DO` body (written `$$...$$`, `'...'` or `E'...'`) are read from where their
command starts, but whether one runs depends on the block's `IF`s and loops, so they are folded
pessimistically:

- one that could only **add** coverage (`ENABLE`, `FORCE`, a `CREATE POLICY` that binds the tenant
  or is `AS RESTRICTIVE`) is assumed not to run;
- one that could **remove or widen** it (`DISABLE`, `NO FORCE`, `DROP POLICY`, an `ALTER POLICY`
  that leaves the policy unbound, an open `CREATE POLICY`, a `DROP TABLE` or rename) is assumed to
  run, so the table's state shows its effect.

Every such statement is reported as unreadable, and so is one whose table cannot be read. A `DROP
TABLE` or rename is reported only when it names a tracked table (a held or tenant-bearing model's
table) or a table the rule cannot name; `DROP TABLE legacy` passes. A plain `CREATE TABLE` (not `IF
NOT EXISTS`) starts a table with no row-level security, so a dropped and recreated table must be
covered again. An `E'...'` body is unescaped as Postgres does it, so an escaped line break (`\n`,
`\012`, `\x0a`, `\r`) ends a `--` comment there.

The finding is per migration file, and `exempt` does not silence it. What clears each one:

| Finding | What clears it |
| --- | --- |
| A statement in a `DO` body whose table is read (any `ENABLE`, `FORCE`, `DISABLE`, `NO FORCE`, `CREATE`, `DROP` or `ALTER POLICY`), or a `DROP TABLE` there whose tables are read | Not applied yet: write the body as plain statements. Applied (its checksum is recorded, so it cannot be edited): list the file in `acknowledgedMigrations` with the reason and the SHA-256 of its content. Its findings are then silenced. A statement that removes or widens coverage is still assumed to run, so it shows in the coverage it leaves. A statement that adds coverage counts only when it is sure to run (see below), so an unconditional `DROP POLICY IF EXISTS <name> ON <table>; CREATE POLICY <name> ...` block counts like plain statements, and one behind an `IF` (an `IF NOT EXISTS ... pg_policies` guard included) or other control flow adds nothing. |
| A rename inside a `DO` body | Write it as a plain `ALTER TABLE ... RENAME TO`. It cannot be acknowledged: the rule cannot tell which name ends up covered. Keep renames out of `DO` bodies. |
| A statement whose table is not read (in a `DO` body or not), or a `DROP TABLE` there with no readable name | Write it as a plain statement that names its table. It cannot be acknowledged. |
| A file that does not lex | Close what it leaves open. No acknowledgment applies. |

In an acknowledged file, a statement that adds coverage (`ENABLE`, `FORCE`, a binding or restrictive
`CREATE POLICY`) is sure to run, and counts, when it sits at the top level of the outermost `BEGIN`
block: no enclosing `IF`, `CASE`, loop or nested block, no `EXCEPTION` section in that block, no
`RETURN`, `EXIT`, `CONTINUE`, `ROLLBACK` or `RAISE` above `NOTICE` before it, and no `ROLLBACK` after
it. Anything else stays silenced but adds no coverage, and that includes a `CREATE POLICY` under
`IF NOT EXISTS (SELECT ... FROM pg_policies ...)`: such a guard can hold while the policy is not
created (the same name on another table, a test on another table, extra conditions). For an
idempotent block that counts, write `DROP POLICY IF EXISTS <name> ON <table>; CREATE POLICY <name> ...`
at the top level of the block.

An acknowledgment is pinned to the content that was reviewed. The hash is SHA-256 (hex) of the file
with line endings normalised to `\n`: for a file committed with LF endings,
`git cat-file blob HEAD:<path> | shasum -a 256` (or `sha256sum`) prints it, and
`migrationContentHash(sql)` from `@noctcore/lint-meta-rules/prisma` computes it. When the file
changes, the entry no longer matches: the finding prints the new hash and nothing is silenced. A
file that does not lex is never silenced (its entry is ignored, and only the lex failure is
reported), and an entry whose file has nothing it can silence is reported as stale.

```ts
acknowledgedMigrations: {
  'prisma/migrations/20240101000000_policies/migration.sql': {
    reason: 'Applied everywhere; an idempotent IF NOT EXISTS around CREATE POLICY, checksum recorded.',
    sha256: '739a45ef5ef12804af3e3a181070fe0d28bde440a1383abcb29b070276cbf0cb',
  },
},
```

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
- Schemas. Tables are keyed by bare name, whatever schema a statement qualifies them with, and a
  model's `@@schema` is not read. So a statement on `other."Invoice"` counts for `Invoice`: a
  `DISABLE`, `DROP TABLE` or `CREATE TABLE other."Invoice"` there weakens or resets `Invoice`'s
  coverage (fails closed), and a project that qualifies everything with its own schema is matched
  by bare name.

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
| `acknowledgedMigrations` | `Record<string, { reason: string; sha256: string }>` | `{}` | Migration path (as the glob returns it) to why its `DO` bodies are accepted and the hash of the reviewed content. While the hash matches, their findings are silenced; what they add counts only when it is sure to run. A rename and a statement whose table is not read stay reported. |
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
