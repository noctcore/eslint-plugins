# @noctcore/eslint-plugin-prisma

Prisma tenancy, data-integrity and transaction guardrails: fence the escape hatches around a
tenant-scoping client extension, keep tenant and soft-delete filters on the queries that need them,
fence single-writer models to their owners, and keep multi-write code transactional.

**Docs:** [noctcore.github.io/eslint-plugins/packages/prisma](https://noctcore.github.io/eslint-plugins/packages/prisma/)

Not a good fit for an app that is not multi-tenant, or keeps tenancy in Postgres row-level security
rather than a Prisma client extension.

## Requirements

- ESLint 9 or 10, flat config (`eslint.config.js`) only.
- `configs.recommended` registers the plugin and sets rule severities, nothing else. It sets no
  `files` and no parser, so it applies to whatever files the rest of your config lints. To lint
  TypeScript, add a `files` pattern and `@typescript-eslint/parser`, as in the quick start.

## Install

```sh
bun add -D @noctcore/eslint-plugin-prisma @typescript-eslint/parser   # or npm i -D / pnpm add -D
```

## Quick start

```js
// eslint.config.js
import tsParser from '@typescript-eslint/parser';
import prisma from '@noctcore/eslint-plugin-prisma';

export default [
  {
    ...prisma.configs.recommended,
    files: ['apps/api/src/**/*.ts'],
    ignores: ['**/*.{spec,test}.ts'],
    languageOptions: { parser: tsParser },
  },
  // Optional: tune a preset rule's options.
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'noctcore-prisma/no-unscoped-prisma-outside-allowlist': ['error', {
        allowIn: ['**/prisma/seed.ts', '**/prisma/migrations/**', '**/common/database/prisma.service.ts'],
        escapeHatchFns: ['runWithoutTenantScope'],
      }],
      'noctcore-prisma/prisma-tx-uses-tx-not-client': ['error', { clientProperties: ['client'] }],
    },
  },
];
```

No project convention is hardcoded. What a Prisma receiver is called (`receiverPattern`), the
unscoped client's property (`unscopedProperty`), escape-hatch functions (`escapeHatchFns`), extra
client properties (`clientProperties`) and transaction-client names (`txRootNames`) are all options
with defaults that fit a conventional Prisma codebase. Which models are tenant-scoped,
soft-deletable or single-writer is never guessed: those lists default to empty.

## Opt-in rules

`recommended` turns on the five rules whose defaults hold with no project knowledge.
`no-raw-sql-outside-allowlist` is opt-in because which files may run raw SQL is a decision of your
project (`allowIn`), and an `*Unsafe` call with fixed text is reported like a dangerous one; turn it on
with `'noctcore-prisma/no-raw-sql-outside-allowlist': 'error'`.
`prisma-write-in-transaction` is opt-in because too few of its reports on real code were problems:
writes that are independent or safe to repeat read the same as writes that must commit together.
Four more need your model registry (`tenantModels`, `softDeleteModels`, `restrictions`) and are left
out of the preset on purpose: an entry that reports nothing would read as coverage you do not have.
`mutation-entry-must-reach-audit` follows calls across files through the type checker, refuses to run
without it, and is not in `recommended` for that reason. The four query-shape rules
(`no-query-in-iteration`, `findmany-requires-bound`, `no-external-io-in-transaction`,
`prisma-contains-requires-escaped-input`) are opt-in while they are new, and the last three read your
exemptions, your external services and your LIKE escaper from their options.
The transaction race rules are opt-in while they are new: `read-before-lock-in-transaction` needs
your lock helpers in `lockFunctions` before it can tell a locked read from an unlocked one,
`create-after-find-needs-unique-mapping` reads your unique-violation helpers from its options, and
`cas-where-must-pin-observed-state` checks nothing until `fields` names your fenced state fields.

```js
// eslint.config.js
export default [
  // ...the quick start's entries, then:
  {
    files: ['apps/api/src/**/*.ts'],
    languageOptions: { parser: tsParser, parserOptions: { projectService: true } },
    rules: {
      'noctcore-prisma/tenant-scoped-tables-require-where': ['error', {
        tenantModels: ['invoice', 'customer'],
        handScopedModels: { notification: ['userId'] },
      }],
      'noctcore-prisma/tenant-write-must-carry-tenant-id': ['error', { tenantModels: ['invoice', 'customer'] }],
      'noctcore-prisma/soft-deletable-tables-require-deleted-at': ['error', {
        softDeleteModels: ['user'],
        softDeleteSpreads: ['notDeleted'],
      }],
      'noctcore-prisma/restrict-model-writes': ['error', {
        restrictions: [
          { models: ['payment'], allowedFiles: ['**/billing/payment.service.ts'], owner: 'PaymentService' },
          {
            models: ['invoice'],
            fields: ['status'],
            allowedFiles: ['**/billing/invoice-lifecycle.service.ts'],
            owner: 'InvoiceLifecycleService',
          },
        ],
      }],
      // Needs type information: `parserOptions.projectService` above.
      'noctcore-prisma/mutation-entry-must-reach-audit': ['error', {
        unauditedModels: ['tourProgress'],
        entryClassDecorators: [{ decorator: 'Processor', methods: ['process'] }],
      }],
      'noctcore-prisma/no-raw-sql-outside-allowlist': ['error', { allowIn: ['**/reports/**/*.sql.ts'] }],
      'noctcore-prisma/no-query-in-iteration': 'error',
      'noctcore-prisma/prisma-write-in-transaction': ['error', { clientProperties: ['client'] }],
      'noctcore-prisma/findmany-requires-bound': ['error', {
        nonBoundingFields: ['tenantId'],
        allowInFunctions: [{ files: ['**/region.repository.ts'], functions: ['listAllRegions'] }],
      }],
      'noctcore-prisma/no-external-io-in-transaction': ['error', {
        receivers: ['fetch', 'storageService', 'mailService', '*Queue.add'],
      }],
      'noctcore-prisma/prisma-contains-requires-escaped-input': ['error', { escapers: ['escapeLike'] }],
      'noctcore-prisma/read-before-lock-in-transaction': ['error', {
        lockFunctions: ['lockAccount'],
        readFunctions: ['findAccountById'],
        writeFunctions: ['updateAccount'],
      }],
      'noctcore-prisma/create-after-find-needs-unique-mapping': ['error', {
        uniqueViolationHelpers: ['isUniqueViolation'],
      }],
      'noctcore-prisma/cas-where-must-pin-observed-state': ['error', { fields: ['order.state'] }],
    },
  },
];
```

## Rules

<!-- begin generated rules -->
<!-- Generated by `bun run docs:readmes` from each rule's meta. Do not edit by hand. -->

✅ on in `recommended` (error) · 🔘 opt-in: not on in `recommended`, enable it yourself · ⚙️ needs options · 🔧 `--fix` · 💡 suggestions · 💭 needs type info · ❌ deprecated

| Rule | Description | Preset | ⚙️ | 🔧 | 💡 | 💭 |
| --- | --- | :-: | :-: | :-: | :-: | :-: |
| [`cas-where-must-pin-observed-state`](https://noctcore.github.io/eslint-plugins/rules/prisma/cas-where-must-pin-observed-state/) | Require a single-row `updateMany` compare-and-swap on a configured state field to pin the state the code read, or a version, rather than a set of allowed from-states. | 🔘 | ⚙️ |  |  |  |
| [`create-after-find-needs-unique-mapping`](https://noctcore.github.io/eslint-plugins/rules/prisma/create-after-find-needs-unique-mapping/) | Require a Prisma create that follows a find on the same model and fields in one function to sit in a `try` whose `catch` maps the unique violation (P2002), since two callers can both find nothing. | 🔘 |  |  |  |  |
| [`findmany-requires-bound`](https://noctcore.github.io/eslint-plugins/rules/prisma/findmany-requires-bound/) | Require a Prisma `findMany` to carry `take` or a scalar equality on a parent id in its `where`, so the rows it returns are bounded by the code and not by how large the table has grown. | 🔘 |  |  |  |  |
| [`mutation-entry-must-reach-audit`](https://noctcore.github.io/eslint-plugins/rules/prisma/mutation-entry-must-reach-audit/) | Require a mutation entry point whose type-resolved call graph reaches a Prisma write to also reach an audit write. Reports only when the whole graph was read. | 🔘 |  |  |  | 💭 |
| [`no-audit-write-in-transaction`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-audit-write-in-transaction/) | Disallow an audit-log write inside a `$transaction` callback, where it rolls back with the business work. It does not check that mutations are audited at all. | ✅ |  |  |  |  |
| [`no-cross-tenant-id-in-where`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-cross-tenant-id-in-where/) | Disallow a Prisma query or write whose tenant id in `where` or `data` is read from client input. Without row-level security, a client-supplied tenant id is a cross-tenant access (IDOR). | ✅ |  |  |  |  |
| [`no-external-io-in-transaction`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-external-io-in-transaction/) | Disallow a call to a configured external service (HTTP, mail, storage, a queue) inside a Prisma `$transaction` callback, where it holds the connection and row locks for as long as the remote end takes and is not undone by a rollback. | 🔘 |  |  |  |  |
| [`no-query-in-iteration`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-query-in-iteration/) | Disallow a Prisma read inside a per-element loop (an array iterator callback, `for...of`, `for...in` or an index loop), the N+1 shape. Keyset sweeps in `while` and `for (;;)` loops are left alone. | 🔘 |  |  |  |  |
| [`no-raw-sql-outside-allowlist`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-raw-sql-outside-allowlist/) | Disallow raw Prisma SQL ($queryRaw, $executeRaw, $queryRawTyped, *Unsafe) that can touch a table outside an allowlist. A raw query has no model, so a tenant-scope extension passes it through unscoped. | 🔘 |  |  |  |  |
| [`no-request-body-in-write`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-request-body-in-write/) | Disallow a Prisma write whose `data` (or `where`) is the raw request body. Passing client input straight through lets a caller set any column (mass assignment) or widen the filter. | ✅ |  |  |  |  |
| [`no-unscoped-prisma-outside-allowlist`](https://noctcore.github.io/eslint-plugins/rules/prisma/no-unscoped-prisma-outside-allowlist/) | Disallow the unscoped Prisma client and tenant-scope escape-hatch functions outside an allowlist of seeds, migrations, isolation tests, and designated system files. | ✅ |  |  |  |  |
| [`prisma-contains-requires-escaped-input`](https://noctcore.github.io/eslint-plugins/rules/prisma/prisma-contains-requires-escaped-input/) | Require the value of `contains`, `startsWith` or `endsWith` in a Prisma filter to be a literal or a call to a configured LIKE escaper. Prisma compiles them to a LIKE, so `%` and `_` in user input match every row. | 🔘 | ⚙️ |  |  |  |
| [`prisma-tx-uses-tx-not-client`](https://noctcore.github.io/eslint-plugins/rules/prisma/prisma-tx-uses-tx-not-client/) | Inside a `$transaction(async (tx) => ...)` callback, writes must go through the `tx` parameter, not the outer client, so they participate in the transaction and roll back together. | ✅ |  |  |  |  |
| [`prisma-write-in-transaction`](https://noctcore.github.io/eslint-plugins/rules/prisma/prisma-write-in-transaction/) | Disallow two or more Prisma writes on one path through a function/method body that are not in a transaction. A partial failure between writes leaves half-written state. | 🔘 |  |  |  |  |
| [`read-before-lock-in-transaction`](https://noctcore.github.io/eslint-plugins/rules/prisma/read-before-lock-in-transaction/) | Require a row read inside a Prisma interactive transaction whose fields reach a later write or guard to come after the configured lock, or the write to pin a version or the observed value. | 🔘 | ⚙️ |  |  |  |
| [`restrict-model-writes`](https://noctcore.github.io/eslint-plugins/rules/prisma/restrict-model-writes/) | Restrict Prisma writes to configured models (or to configured columns of them) to the files that own those writes, including nested relation writes. It fences who writes; it does not validate which values or state transitions are legal. | 🔘 | ⚙️ |  |  |  |
| [`soft-deletable-tables-require-deleted-at`](https://noctcore.github.io/eslint-plugins/rules/prisma/soft-deletable-tables-require-deleted-at/) | Require a filtered read or bulk write on a soft-deletable Prisma model to exclude soft-deleted rows in its `where`. Soft delete is convention only, with no Prisma extension injecting the filter, so a query that omits it reads and mutates deleted rows. | 🔘 | ⚙️ |  |  |  |
| [`tenant-scoped-tables-require-where`](https://noctcore.github.io/eslint-plugins/rules/prisma/tenant-scoped-tables-require-where/) | Require every tenant field in the `where` of a read or bulk write on a tenant-scoped model through the unscoped client, and a scope column in the `where` of any query on a hand-scoped model. | 🔘 | ⚙️ |  |  |  |
| [`tenant-write-must-carry-tenant-id`](https://noctcore.github.io/eslint-plugins/rules/prisma/tenant-write-must-carry-tenant-id/) | Require every tenant field in the `data` of a create on a tenant-scoped Prisma model through the unscoped client, which does not inject the tenant scope. | 🔘 | ⚙️ |  |  |  |
<!-- end generated rules -->

Three rules state a limit loudly, because their names could be read as promising more:
`restrict-model-writes` fences WHO writes a model, and does not validate state transitions;
`no-audit-write-in-transaction` polices WHERE an audit write sits, and does not check that mutations
are audited. `mutation-entry-must-reach-audit` is the rule that checks audits exist, and it states its
own limit in its name: it proves an audit is reachable from each mutation entry point, not that every
mutating method audits.

### Building blocks

The package also exports the pieces its rules are built on, so a project's own tooling reads the
same definitions instead of a copy that drifts: the Prisma method sets (`PRISMA_WRITE_METHODS`,
`PRISMA_DELEGATE_METHODS`, ...), a small schema reader (`parsePrismaSchema`, `loadPrismaSchema`,
`tenantBearingAccessors`) and `reconcileTenantRegistry`, which checks a tenant-scope registry
against the schema so a new tenant-bearing table cannot ship with no boundary.

## Severity policy

Every rule is `error` or `off`, never `warn`: a warning is a rule nobody obeys. See the
[severity policy](https://noctcore.github.io/eslint-plugins/getting-started/#severity-policy).
