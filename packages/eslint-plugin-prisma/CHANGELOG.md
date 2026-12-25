# @noctcore/eslint-plugin-prisma

## 1.3.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-25](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-25).

### Minor Changes

- `no-raw-sql-outside-allowlist` leaves `recommended` and no longer reports a raw method that a test only uses as a mock. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-raw-sql-outside-allowlist/))

  **Behaviour change:** `recommended` no longer checks raw SQL, including the `*Unsafe` methods, which did catch a real problem.

  **Action needed:** to keep the check, add `'noctcore-prisma/no-raw-sql-outside-allowlist': 'error'` to your config.

- `prisma-write-in-transaction` leaves `recommended`, and no longer reports writes that are already atomic or that cannot both run. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/prisma-write-in-transaction/))

  **Behaviour change:** `recommended` no longer checks for writes outside a transaction. The name `tx` alone does not make a parameter a transaction client. Test files and `test`, `tests`, `testing`, `__tests__` and `__mocks__` folders are no longer checked, looking only at the path below the working directory; set `allowIn: []` to check them again.

  **Action needed:** to keep the check, add `'noctcore-prisma/prisma-write-in-transaction': 'error'` to your config.

### Patch Changes

- `no-request-body-in-write` no longer checks a file that imports from `msw`, `msw/*` or `@mswjs/data`. ([#511](https://github.com/noctcore/eslint-plugins/pull/511), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-request-body-in-write/))

  **Behaviour change:** a file that imports one of these modules and also writes through a real Prisma client is no longer checked.

## 1.2.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Minor Changes

- `mutation-entry-must-reach-audit` gains `entryMethods`, `entryClassDecorators` and `reportOpaque`, so queue processors and jobs can be entries and unreadable entries can be reported. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/mutation-entry-must-reach-audit/))

- Add `cas-where-must-pin-observed-state`, which flags a single-row `updateMany` compare-and-swap that pins a state field to a set of from-states instead of the state the code read. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/cas-where-must-pin-observed-state/))

- Add `create-after-find-needs-unique-mapping`, which flags a create after a find on the same model in one function with no catch that maps the unique violation. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/create-after-find-needs-unique-mapping/))

- Add `read-before-lock-in-transaction`, which flags a row read in an interactive transaction whose fields reach a write or guard before the lock. ([#460](https://github.com/noctcore/eslint-plugins/pull/460), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/read-before-lock-in-transaction/))

### Patch Changes

- Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster. ([#456](https://github.com/noctcore/eslint-plugins/pull/456))

- Updated dependencies: `@noctcore/eslint-utils@0.4.0`

## 1.1.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-04](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-04).

### Minor Changes

- Add four opt-in query-shape rules: `no-query-in-iteration`, `findmany-requires-bound`, `no-external-io-in-transaction` and `prisma-contains-requires-escaped-input`. ([#420](https://github.com/noctcore/eslint-plugins/pull/420), [docs](https://noctcore.github.io/eslint-plugins/rules/prisma/no-query-in-iteration/))

## 1.0.2

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01), [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f)]:
  - @noctcore/eslint-utils@0.3.1

## 1.0.1

### Patch Changes

- [#379](https://github.com/noctcore/eslint-plugins/pull/379) [`349a02f`](https://github.com/noctcore/eslint-plugins/commit/349a02f4a187016d1c648cbad38147ecb7837021) Thanks [@Shironex](https://github.com/Shironex)! - Loading the plugin no longer loads `typescript`. Only `mutation-entry-must-reach-audit` uses the compiler, and it now loads it when it runs, so a config without that rule on a JavaScript parser saves the load, roughly 150 to 200 ms and its memory per ESLint process and worker. The rule reports exactly what it did before, in both the ESM and the CommonJS build.
  
  `typescript` stays a required peer dependency. If it cannot be loaded, the plugin and its other rules still work, and `mutation-entry-must-reach-audit` stops the run with an error that names the rule and says to install `typescript`.
- Updated dependencies [[`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3), [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f), [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9), [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c), [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf)]:
  - @noctcore/eslint-utils@0.3.0

## 1.0.0

### Major Changes

- [#185](https://github.com/noctcore/eslint-plugins/pull/185) [`3526608`](https://github.com/noctcore/eslint-plugins/commit/3526608ae7491e50ef7253055b97d5befd91571d) Thanks [@Shironex](https://github.com/Shironex)! - First stable release. These plugins are used by real projects and their presets follow the settled policy: `recommended` holds rules that are safe for any repo, and house conventions moved to `strict` in the plugins that have them (architecture, code-quality, contracts, react). From 1.0 on, a rule entering `recommended` or a rule's default becoming stricter is a major change, so a caret range on 1.x keeps getting fixes and new opt-in rules without surprise errors.
  
  Peer ranges stay at `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7`. Renamed options and merged rules keep their old names as deprecated aliases through 1.x.

### Minor Changes

- [#180](https://github.com/noctcore/eslint-plugins/pull/180) [`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3) Thanks [@Shironex](https://github.com/Shironex)! - File exemptions are now called `allowIn` in every plugin, like the rules that already used that name (code-quality, react, dates, electron, prisma `tenant-scoped-tables-require-where` and `soft-deletable-tables-require-deleted-at`).
  
  | Rule | New option | Deprecated alias |
  | --- | --- | --- |
  | architecture `barrel-purity` | `allowIn` | `allow` |
  | architecture `colocated-test-required` | `allowIn` | `ignore` |
  | architecture `component-folder-structure` | `allowIn` (default `['**/ui/**']`) | `ignorePaths` |
  | architecture `filename-matches-export` | `allowIn` | `ignore` |
  | architecture `index-must-reexport-default` | `allowIn` | `ignorePaths` |
  | contracts `money-must-be-decimal` | `allowIn` | `allowedFiles` |
  | contracts `no-direct-process-env` | `allowIn` | `allowedFiles` |
  | prisma `no-raw-sql-outside-allowlist` | `allowIn` | `allowedFiles` |
  | prisma `no-unscoped-prisma-outside-allowlist` | `allowIn` | `allowedFiles` |
  
  Nothing breaks: the old names keep working through 1.x. When both the old name and `allowIn` are set, their globs are combined; when neither is set, the rule's default list applies as before. Scope options that turn a rule on (`include`, `files`) and prisma `restrict-model-writes` `restrictions[].allowedFiles` (who may write a model) keep their names.
  
  `@noctcore/eslint-utils` adds `resolveAllowIn(options, aliases, defaults)` and `allowInAliasDescription(alias)` for rules that read the option.

### Patch Changes

- [#155](https://github.com/noctcore/eslint-plugins/pull/155) [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5) Thanks [@Shironex](https://github.com/Shironex)! - Cap the peer ranges at what CI tests: `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7` (lint-meta-rules declares only the eslint peer). typescript-eslint 8 refuses TypeScript 7, and no CI leg runs ESLint 11 yet; a range widens once a leg proves the next major.

- [#80](https://github.com/noctcore/eslint-plugins/pull/80) [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c) Thanks [@Shironex](https://github.com/Shironex)! - Give CommonJS consumers their own type declarations. Each `exports` entry now has one `types` per condition: `import` resolves `index.d.ts` and `require` resolves `index.d.cts`, the file tsup already emitted. Before, a CommonJS TypeScript project got the ESM declarations for the `.cjs` build.

- [#178](https://github.com/noctcore/eslint-plugins/pull/178) [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70) Thanks [@Shironex](https://github.com/Shironex)! - Repo-relative file globs now match. ESLint passes rules the absolute filename, and every file-scope option (`allowIn`, `allowedFiles`, `ignorePaths`, `ignore`, `include`, `allow` on barrels, `files`) anchored its globs on that absolute path, so a glob written like a flat-config `files` entry, such as `apps/server/**`, silently never matched. Only `**/`-prefixed globs worked.
  
  `@noctcore/eslint-utils` adds `fileMatchesAnyGlob(filename, globs, cwd)`, which tries a glob against the absolute path, the path relative to `context.cwd` and the path relative to the workspace root (the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`), plus `findRepoRoot`, `fileScopeCandidates`, `relativeInside` and `ROOT_MARKERS`. Every rule that takes file globs now uses it; prisma already matched the root-relative path and now also matches the cwd-relative one.
  
  What a consumer sees: `**/`-prefixed globs behave exactly as before. A relative glob that never matched now does, so an allowlist exempts the files it names (fewer reports), and an opt-in scope such as async-safety `no-shared-mutable-module-state` `include`, architecture `colocated-test-required` `include`, react `enforce-context-consumption` `files` or the prisma soft-delete `files` now arms the rule on the files it names (possibly new reports). A project that spreads `recommended` with default options sees no change.

- [#97](https://github.com/noctcore/eslint-plugins/pull/97) [`d5db997`](https://github.com/noctcore/eslint-plugins/commit/d5db99734ce3749efe6b7e1eebe1b342e45892d9) Thanks [@Shironex](https://github.com/Shironex)! - Docs only: every rule that reads another file (a schema, a catalog, a directory listing, a workspace manifest) now says so, notes that `eslint --cache` keeps the old result when that file changes, and links the new "Rules that read other files" page. No rule behaviour changes.

- [#106](https://github.com/noctcore/eslint-plugins/pull/106) [`1f57e60`](https://github.com/noctcore/eslint-plugins/commit/1f57e6027007cd4956cc9a382c915c1371f2209e) Thanks [@Shironex](https://github.com/Shironex)! - The `recommended` config object now has a `name` (`noctcore-<plugin>/recommended`), so the ESLint config inspector and config error messages show which block it is instead of an anonymous one. Nothing else about the preset changes.

- [#164](https://github.com/noctcore/eslint-plugins/pull/164) [`228e15e`](https://github.com/noctcore/eslint-plugins/commit/228e15ee0a74362572dc53c847609734c479abd7) Thanks [@Shironex](https://github.com/Shironex)! - The schema reader behind the schema-aware rules (and the exported `loadPrismaSchema`) now caches each `.prisma` file through the shared mtime file cache from `@noctcore/eslint-utils`, and reuses a parse only while every source file is unchanged. Before, a schema folder was keyed on the newest mtime across its files, so editing a file whose mtime stayed below a sibling's (a checkout or copy that preserves timestamps) kept serving the old parse in a long-running ESLint server.

- [#156](https://github.com/noctcore/eslint-plugins/pull/156) [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d) Thanks [@Shironex](https://github.com/Shironex)! - `@noctcore/eslint-utils` now holds the helpers the plugins had copied: `matchesAnyGlob` / `globToRegExp` / `toPosixPath`, `createFileCache` (an mtime-keyed file cache), `calleePath`, `runnerName`, `enclosingFunction` / `isFunctionNode`, `walkSome` / `forEachDescendant`, `isSelfOrAncestor`, `unwrapTypeWrappers`, `isStaticMemberAccess`, and the logger-call detection from the observability plugin. The plugins use them instead of their own copies.
  
  Rule behaviour is unchanged, with one widening of glob syntax: every file-scope option now takes `{a,b}` alternation with wildcards and nesting inside. Before, async-safety and architecture treated braces as literal characters, and react, code-quality and prisma treated wildcards inside braces as literal characters; no real path contains those, so only patterns that could never match before are affected.
- Updated dependencies [[`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3), [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5), [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c), [`bd8ee6a`](https://github.com/noctcore/eslint-plugins/commit/bd8ee6afedd488ed8f582c0d3d9293db44cca7a7), [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70), [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5), [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d)]:
  - @noctcore/eslint-utils@0.2.0

## 0.5.2

### Patch Changes

- [#46](https://github.com/noctcore/eslint-plugins/pull/46) [`59c6c1f`](https://github.com/noctcore/eslint-plugins/commit/59c6c1f900670e9c015429cb6b54787fc6a06719) Thanks [@Shironex](https://github.com/Shironex)! - Documentation only, no rule behaviour change. The README rules table now marks every rule as either ✅ on in `recommended` or 🔘 opt-in (off or left out of the preset), in a Preset column, so a rule you have to enable yourself no longer shows up as a blank row. Opt-in rule docs say the same in their status line. Package descriptions on npm now list what each plugin actually covers, and the monorepo quick start says plainly that `recommended` enables nothing until you give the rules your workspace scope.

## 0.5.1

### Patch Changes

- [#44](https://github.com/noctcore/eslint-plugins/pull/44) [`da6ce97`](https://github.com/noctcore/eslint-plugins/commit/da6ce97dbfa4eb3a3bb39444929276661d8857b7) Thanks [@Shironex](https://github.com/Shironex)! - Documentation only, no rule behaviour change. The README now follows the same layout in every
  package: requirements, install, a quick start with `files` and the TypeScript parser, one config
  block for every opt-in rule, the rules table and the severity policy. Every rule doc now has the same
  sections in the same order: why, what it flags, what it does not flag, options, when not to use it.

- [#40](https://github.com/noctcore/eslint-plugins/pull/40) [`132a0a0`](https://github.com/noctcore/eslint-plugins/commit/132a0a0dd147abe504a946b1cfd0621b6a103885) Thanks [@Shironex](https://github.com/Shironex)! - Documentation only, no rule behaviour change. Each package's npm page now links to its page on the
  docs site (`homepage` and a **Docs** link at the top of the README), and every plugin README states
  its requirements: ESLint 9 or newer, flat config only, and a `recommended` preset that sets no `files`
  and no parser, with a snippet for linting TypeScript. `@noctcore/eslint-utils` ships a README. Rule
  docs describe what a rule does today; third-party credits moved to a short section at the end.

- [#41](https://github.com/noctcore/eslint-plugins/pull/41) [`b25246e`](https://github.com/noctcore/eslint-plugins/commit/b25246e914911df10ab1119252cf665eaa71fb70) Thanks [@Shironex](https://github.com/Shironex)! - Documentation only, no rule behaviour change. The rules table in each README is now generated from
  the rules' own metadata, with the same columns in every package: in `recommended`, needs options,
  fixable, suggestions, needs type information. Rule links point at the docs site. Every rule doc
  now opens with a one-line status header saying the same. Rules that do nothing until configured
  carry a new `meta.docs.requiresOptions: true`, and `@noctcore/eslint-utils` types that field
  (`NoctcoreRuleDocs`). A project that spreads `recommended` sees no new errors.
- Updated dependencies [[`132a0a0`](https://github.com/noctcore/eslint-plugins/commit/132a0a0dd147abe504a946b1cfd0621b6a103885), [`b25246e`](https://github.com/noctcore/eslint-plugins/commit/b25246e914911df10ab1119252cf665eaa71fb70)]:
  - @noctcore/eslint-utils@0.1.2

## 0.5.0

### Minor Changes

- [#16](https://github.com/noctcore/eslint-plugins/pull/16) [`7a6494e`](https://github.com/noctcore/eslint-plugins/commit/7a6494e3e9c31cd8e48e76b7365a5a45977cc5a0) Thanks [@Shironex](https://github.com/Shironex)! - New rule `no-request-body-in-write`, in `recommended` at `error`: a project that spreads `recommended` will see new errors wherever a Prisma write takes its payload straight from the request.

  It flags mass assignment: a write whose `data` (or an `upsert`'s `create` / `update`) is `req.body`, `request.body`, `ctx.request.body`, `req.query`, `await req.json()`, `await request.json()`, `c.req.json()`, `c.req.parseBody()` or `Object.fromEntries` over a `FormData`, directly, through a `const`, as a spread, as a `createMany` element or inside a nested relation write. It also flags the same input used as a write's `where`, where a caller can send operators and widen an `updateMany` or `deleteMany`. It leaves alone anything parsed first (`Schema.parse(req.body)`), fields picked one by one, and spreads it cannot trace to a source. The source list is the `sources` option.

## 0.4.0

### Minor Changes

- [`2f0ab61`](https://github.com/noctcore/eslint-plugins/commit/2f0ab6132241ae12c5c6793ee1829f64d1fd6ffc) Thanks [@Shironex](https://github.com/Shironex)! - `soft-deletable-tables-require-deleted-at` gains `allowInFunctions`, which exempts named functions in matching files instead of whole files. A call belongs to its nearest named enclosing function, looking through anonymous callbacks, so every other query in an exempt file stays policed.

## 0.3.2

### Patch Changes

- [`734f0f6`](https://github.com/noctcore/eslint-plugins/commit/734f0f610b8b17dd112f514965b3b2d6bbbdf452) Thanks [@Shironex](https://github.com/Shironex)! - Report the real package version in `meta.version`.

  Every plugin published a `meta.version` taken from a literal in its source while the
  version itself came from changesets, so the two drifted: all nine were behind, contracts
  by three minors (it said `0.3.0` while publishing `0.6.0`) and prisma by two (`0.1.0`
  against `0.3.1`). ESLint reads that field to identify a plugin, so anything keyed on
  plugin identity saw a build that had not existed for months.

  The constant is now written from package.json during `version-packages`, and a test
  compares the two so they cannot drift apart again.

- Updated dependencies [[`3166c84`](https://github.com/noctcore/eslint-plugins/commit/3166c8468dcfa29e6c964aa3d0035461b2420e6a)]:
  - @noctcore/eslint-utils@0.1.1

## 0.3.1

### Patch Changes

- [`bd6d25e`](https://github.com/noctcore/eslint-plugins/commit/bd6d25e7a0a0d46bd62b331d52acaf890171c429) Thanks [@Shironex](https://github.com/Shironex)! - Every rule doc's examples now run as tests. Each fence is labelled `bad` (the rule must report it), `good` (the rule must not), or `prose` (not run, with the reason stated), and a good example that only passes by moving file or changing options says so.

  Running them corrected three docs. `no-sensitive-fields-in-logs` offered `{ password: redact(password) }` as the fix, which the rule reports twice. `prefer-parallel-awaits` showed module-scope awaits, which the rule never checks. `single-semantic-module` fenced a JSX example as `ts`, where it does not parse. `no-process-exit` gained the example it never had.

## 0.3.0

### Minor Changes

- [`45e85e4`](https://github.com/noctcore/eslint-plugins/commit/45e85e4fe5cdfe75646fb6cb09adc63a56296644) Thanks [@Shironex](https://github.com/Shironex)! - Add `mutation-entry-must-reach-audit`, the rule that checks audits exist, where `no-audit-write-in-transaction` only checks where they sit.

  For each mutation entry point (a method decorated `@Mutation()` by default, configurable with `entryDecorators`), it follows the calls the TypeScript checker resolved across files and reports the entry when a Prisma write is reachable, no audit write is reachable, and the whole call graph was read. An entry with an edge the rule cannot read (an interface or abstract method, a function held in a parameter, a value typed `any`) is skipped, never reported. `unauditedModels` exempts models whose writes are deliberately not audited, and `ignoreEntries` exempts single entries.

  It proves that an audit is reachable from the entry, not that it runs on every path or records this write, and it does not look at mutations no entry point reaches. It needs type information and throws without it, so it is not in `recommended`. The docs list its blind spots and a measurement on a production API: 80 entries, 7 reported, all 7 hand-checked.

## 0.2.0

### Minor Changes

- [`9da6b66`](https://github.com/noctcore/eslint-plugins/commit/9da6b66d6c1089916fa7d2c257321bd82ccb916e) Thanks [@Shironex](https://github.com/Shironex)! - Six more rules, moved from a consumer's workspace-local plugin and generalized so no project convention or domain name is hardcoded.

  - `tenant-scoped-tables-require-where`: unscoped-client reads and bulk writes on tenant models filter by every tenant column; hand-scoped models (`handScopedModels`, the shape of `TenantRegistry['handScopedModels']`) filter by one of their scope columns on any client.
  - `tenant-write-must-carry-tenant-id`: unscoped-client creates on tenant models set every tenant column in `data`.
  - `no-cross-tenant-id-in-where`: a tenant id in `where` / `data` is never read from a client-input root. Polices every model unless `tenantModels` narrows it. In `recommended`.
  - `soft-deletable-tables-require-deleted-at`: filtered reads and bulk writes on soft-deletable models exclude deleted rows, recognising configured helper spreads.
  - `restrict-model-writes`: one configurable single-writer fence replacing three per-domain rules. Each restriction names its models, the files allowed to write them and optionally the columns it is scoped to; nested relation writes are derived from the Prisma schema. It fences who writes and does NOT validate state transitions.
  - `no-audit-write-in-transaction`: no audit-log write inside a `$transaction` callback. Moved from a rule named `mutating-service-must-audit` and renamed for what it does: it does NOT check that mutations are audited. In `recommended`.

  The tenant, soft-delete and write-fence rules take the project's model lists as options that default to empty, and are left out of `recommended`. Also exports the `ModelWriteRestriction` type.

## 0.1.0

### Minor Changes

- [`b0c2bf9`](https://github.com/noctcore/eslint-plugins/commit/b0c2bf9184440275f4c4c29e0af7fa000a3267b1) Thanks [@Shironex](https://github.com/Shironex)! - New package: Prisma tenancy and transaction guardrails, moved from a consumer's workspace-local plugin so projects inherit them by installing a package instead of copying rules. Four rules, all in `recommended`: `no-unscoped-prisma-outside-allowlist`, `no-raw-sql-outside-allowlist`, `prisma-write-in-transaction` and `prisma-tx-uses-tx-not-client`.

  No project convention is hardcoded. The Prisma receiver name (`receiverPattern`, default `prisma`), the unscoped client's property (`unscopedProperty`, default `unscoped`), escape-hatch functions (`escapeHatchFns`, default none), extra client properties such as a repository's `this.client` (`clientProperties`, default none) and transaction-client names (`txRootNames`, default `tx`) are all documented options. Allowlist globs match both the absolute path and the workspace-root-relative path, with no glob dependency.

  Also exports the shared building blocks: the Prisma method sets, a small schema reader and `reconcileTenantRegistry`.
