# @noctcore/lint-meta-rules

## 1.5.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Minor Changes

- Six new opt-in rules: `docs-cited-paths-exist`, `claude-md-imports-agents-md`, `agent-doc-size`, `no-em-dash`, `translation-catalog-parity` and `comment-rule-id-exists`. ([#459](https://github.com/noctcore/eslint-plugins/pull/459), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/no-em-dash/))

  **Behaviour change:** none for a bare `createAllRules()`. Four rules are in the main entry but in `OPT_IN_RULE_IDS`, so it skips them (code that builds every rule from `RULE_FACTORIES` or `RULE_IDS` itself does build them now, and `no-em-dash` fires on all tracked text unless you exclude paths), and the other two are on the `/i18n` and `/resolved-config` entries, which are not in `createAllRules()` at all. A project that spreads the defaults sees no new violation.

  **Action needed:** none to upgrade. To adopt a rule, create it with its options (`catalogs`, `configGlobs`, `docGlobs`, `exclusions` and so on) and add it to your registry; see each rule's page.

- Two new opt-in rules on the `@noctcore/lint-meta-rules/typescript` entry: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir`. ([#461](https://github.com/noctcore/eslint-plugins/pull/461), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/spawn-cmd-shim-safe/))

  **Behaviour change:** `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir` change nothing for a project on the defaults, because both are on a sub-entry that `createAllRules()` never builds. `node-version-parity` does run in a bare `createAllRules()` (and fails CI by default), and the main new case is a Dockerfile it did not report before under the default options: `ARG BASE=node:20-slim` with `FROM $BASE` while `.nvmrc` says 22 now fails the rule, because the ARG default is resolved (see below). Both new rules need the optional peer `typescript`.

  **Action needed:** if `node-version-parity` now reports `FROM node:20...` for an `ARG BASE=node:20-slim` and `FROM $BASE` while your `.nvmrc` says 22, align the ARG default with the version file (the build already used that default unless a `--build-arg` overrides it). Nothing else is needed to upgrade. To adopt a new rule, create it with its options and add it to your registry; see each rule's page.

### Patch Changes

- Updated dependencies: `@noctcore/eslint-plugin-contracts@1.3.0`, `@noctcore/eslint-plugin-prisma@1.2.0`

## 1.4.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-04](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-04).

### Minor Changes

- Add five lint-meta rules (RLS policy coverage, tenant composite foreign keys, compose hardening, env secrets refused in production, recipient query filters) and a new `/env` entry. ([#422](https://github.com/noctcore/eslint-plugins/pull/422), [docs](https://noctcore.github.io/eslint-plugins/rules/lint-meta-rules/rls-policy-coverage/))

  **Behaviour change:** none for existing setups. `createAllRules()` is unchanged, because `compose-service-hardening` sits in `OPT_IN_RULE_IDS`; the four sub-entry rules (`rls-policy-coverage`, `tenant-relation-composite-fk` and `recipient-query-excludes-removed` on `/prisma`, `env-example-secrets-refused-in-prod` on the new `/env`) run only when you register them, and the env and recipient rules stay inert until configured. `tenant-model-registry-parity` gains `tenantFields` glob patterns and an `ownerModels` option; its defaults are unchanged.

  **Action needed:** if you register `rls-policy-coverage` and an applied migration holds a `DO` block that touches row-level security (an idempotent `DROP POLICY IF EXISTS ...; CREATE POLICY ...`), list it in `acknowledgedMigrations` with the reason and the SHA-256 of its content (`migrationContentHash`); its findings are then silenced, and its statements that add coverage count only when they are sure to run (top level of the outermost block; one under any `IF`, a `pg_policies` guard included, adds nothing, so write idempotent coverage as a top-level `DROP POLICY IF EXISTS <name> ON <table>; CREATE POLICY <name> ...`). Unacknowledged, statements in a `DO` body that add coverage are assumed not to run and ones that remove or widen it are assumed to run. A rename inside a `DO` body cannot be acknowledged.

### Patch Changes

- Updated dependencies: `@noctcore/eslint-plugin-prisma@1.1.0`

## 1.3.1

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01)]:
  - @noctcore/eslint-plugin-contracts@1.2.2
  - @noctcore/eslint-plugin-prisma@1.0.2

## 1.3.0

### Minor Changes

- [#357](https://github.com/noctcore/eslint-plugins/pull/357) [`32c387e`](https://github.com/noctcore/eslint-plugins/commit/32c387ecea03616491a75ecd7d444d4935994cb1) Thanks [@Shironex](https://github.com/Shironex)! - `node-version-parity` gets three opt-in options for the setups it passes by default, so a repo that has adopted the convention can close each gap. All default to today's behavior.
  
  - `requireVersionFile` (default `false`): report a missing version file instead of staying dormant. With no file there is no major, so nothing else is checked.
  - `reportUnresolvableFrom` (default `false`): also report a variable `FROM` that does not mention node (`FROM $BASE`, `FROM ${BASE}`).
  - `allowExpressionNodeVersion` (default `true`): set it to `false` to report a setup-node `node-version` written as an expression (`${{ vars.NODE_VERSION }}`, a matrix included), with a pointer to `node-version-file`.

- [#357](https://github.com/noctcore/eslint-plugins/pull/357) [`591be4c`](https://github.com/noctcore/eslint-plugins/commit/591be4c90bd58f98a16957470b073a89109e65a0) Thanks [@Shironex](https://github.com/Shironex)! - `github-actions-expression-syntax` now checks the shape inside a closed `${{ }}`, and two `if:` mistakes. Workflows that passed before can now report.
  
  - Inside an expression: an empty `${{ }}`, unbalanced brackets (an unclosed call, an extra `)`), an operator with no left or right operand, two operands with no operator between them, an empty call argument, and `=`, `&` or `|` where `==`, `&&` or `||` was meant. A string that is never closed now gets its own message instead of "no closing `}}`". Names are not checked (an unknown function or context passes), and a `-` inside a name (`needs.build-job`) is part of the name.
  - A job or step `if:` with any text outside its `${{ }}`, which GitHub reads as a string and so is always true, and an unquoted `if:` that starts with `!`, which YAML reads as a tag. The value is checked untrimmed, as GitHub reads it, so spaces inside quotes and the trailing newline of a `|`, `>`, `|+` or `>+` block are reported too (write `|-` or `>-`; spaces after the `}}` count as padding in any style). A core tag such as `!!str` is not reported, and an `if` key elsewhere (an action input under `with:`) is not a condition.
  - Workflows are now read with a YAML parser (the `yaml` package, a new dependency with no dependencies of its own) instead of line by line. Each scalar, key or value, plain, quoted or block, is checked as GitHub gets it, at its exact source line: comments never reach the checks, a `''` in a single-quoted value is one quote, double-quoted escapes are decoded, and a `#` inside a quoted value or a `|` / `>` block scalar is text. In a plain value ` #` starts a comment, so `if: ${{ github.ref == 'a #b' }}` is reported as unclosed, with a hint to quote the value. A CRLF workflow is read like an LF one.
  - A workflow GitHub fails to load is now reported: a duplicate key (compared without case; keys holding `${{` are skipped, as GitHub does), an alias to an undefined anchor, more than one document, a `---` or `...` line inside a quoted value or flow collection, an unclosed quote or bracket, a tab as indentation. It was passed silently before. Shapes GitHub's reader accepts are not reported: the parse is not strict, and a flow collection or quoted value continued below its parent's indent is read as GitHub reads it.

- [#297](https://github.com/noctcore/eslint-plugins/pull/297) [`14e585e`](https://github.com/noctcore/eslint-plugins/commit/14e585ecffc624a0f92389bbcc0687194840c024) Thanks [@Shironex](https://github.com/Shironex)! - Two new opt-in factories, both listed in `OPT_IN_RULE_IDS`, so a bare `createAllRules()` builds neither and projects see no new violations until they name them in `optIn` or call the factory:
  
  - `createGithubActionsPackageCacheRule` (`github-actions-package-cache`): a job that installs with npm, pnpm or yarn must set the matching `cache:` on one of its `actions/setup-node` steps (inputs read as a block or a one-line flow mapping; npm with a `packageManager` field relies on the automatic cache of setup-node v6 and later), and a job that runs `bun install` must have an `actions/cache` step (the Bun setup action caches only the bun binary). Options `managers`, `setupActions`, `cacheActions`, `workflowGlobs`, `ciCritical`.
  - `createSharedToolVersionParityRule` (`shared-tool-version-parity`): workspace packages that declare the same dev tool (default `eslint`, `typescript`, `prettier`, `typescript-eslint`, `@eslint/js`, plus any `toolPrefixes`) must declare the same version, compared as written; a tool declared by one package is never reported, and `workspace:` and `catalog:` specifiers are skipped. Options `tools`, `toolPrefixes`, `workspaces` (default the root `workspaces` or `pnpm-workspace.yaml`), `includeRoot`, `fields`, `ciCritical`.
  
  The shared YAML comment stripper used by every workflow rule is now a linear scan, and it now also strips a trailing comment on a CRLF line (the old pattern left `cache: pnpm # note\r` whole), so workflow rules read values in CRLF workflows the same as in LF ones.

- [#298](https://github.com/noctcore/eslint-plugins/pull/298) [`b22c532`](https://github.com/noctcore/eslint-plugins/commit/b22c532bf635f252df32fce59d263a76db539134) Thanks [@Shironex](https://github.com/Shironex)! - Three new opt-in factories for Rust codebases, all text only (they never run cargo) and all listed in `OPT_IN_RULE_IDS`, so a bare `createAllRules()` builds none of them:
  
  - `createRustModuleShapeRule` (`rust-module-shape`): no `.rs` file over `maxCodeLines` code lines (blank, comment and `#[cfg(test)]` module lines excluded), and every `mod.rs` only declares and re-exports modules. Optional ratchet baseline through `baselineDir` (keys `size:<file>` and `manifest:<file>`) that tightens itself like `file-size-ratchet` (`tightenRatio`), `advisoryCodeLines`, `manifestItems`, `exclude`.
  - `createRustLayerRankRule` (`rust-layer-rank`): a layer may depend only on strictly lower-ranked layers. `module` mode ranks the top-level modules of one crate from `crate::` paths (grouped imports included) and `super::` paths resolved from the file's module depth, with `facades`, `toleratedGroups`, `forbiddenEdges` and `exempt`; `crate` mode ranks the crates of a workspace from `<prefix>_<crate>` paths and `use` / `extern crate` declarations, and from `Cargo.toml` dependency tables (quoted keys, `[dependencies.<name>]` headers and renamed `package = "..."` entries included).
  - `createRustCommandPlacementRule` (`rust-command-placement`): a command handler attribute (default `#[tauri::command]` or `#[command]`) only inside `allowIn` and never inside `denyIn`.
  
  Comments, doc comments and string contents are never read, so documentation that names a banned edge or spells the attribute is not reported.

### Patch Changes

- [#367](https://github.com/noctcore/eslint-plugins/pull/367) [`f5abaac`](https://github.com/noctcore/eslint-plugins/commit/f5abaacb1598a4f8128199cc0932680e84ca9014) Thanks [@Shironex](https://github.com/Shironex)! - `github-actions-expression-syntax` no longer reports a valid workflow as not valid YAML when an under-indented flow collection holds a quoted value after an anchor or tag (`&a "x #y]"`, `!!str "x"`) or right after a `:` (`"os":"{ubuntu"`). The repair of such a collection read the `[`, `{` or ` #` inside the quote as structure, re-indented the rest of the file and hid any real expression error behind a false load failure. When a whole-collection repair still leaves the file unparsed, it is now read again one line at a time, so a repair alone never makes a valid file fail. A comment written right after a flow indicator (`[x,#c`) is now spaced at every site in one pass instead of one parse each.

- [#306](https://github.com/noctcore/eslint-plugins/pull/306) [`657e4a6`](https://github.com/noctcore/eslint-plugins/commit/657e4a6c6b921b00606e31de7b2c555c111bb759) Thanks [@Shironex](https://github.com/Shironex)! - Rule messages no longer use em dashes; the wording is otherwise unchanged.
- Updated dependencies [[`349a02f`](https://github.com/noctcore/eslint-plugins/commit/349a02f4a187016d1c648cbad38147ecb7837021), [`0d7ff79`](https://github.com/noctcore/eslint-plugins/commit/0d7ff7956d0d2b34c2fc9c31b72c4fc0dd5ed5ba)]:
  - @noctcore/eslint-plugin-prisma@1.0.1
  - @noctcore/eslint-plugin-contracts@1.2.1

## 1.2.0

### Minor Changes

- [#238](https://github.com/noctcore/eslint-plugins/pull/238) [`a700b57`](https://github.com/noctcore/eslint-plugins/commit/a700b57229795833d1ae5bde44bb9c1939eab31c) Thanks [@Shironex](https://github.com/Shironex)! - Add the `eslint-rules-not-weakened` rule and its factory `createEslintRulesNotWeakenedRule`, exported from `@noctcore/lint-meta-rules/resolved-config` beside `eslint-config-no-warn`. It takes a `pinned` map of rule id to the minimum the rule must hold, as a severity (`'error'`) or a severity plus option keys that must match (`['error', { assertionStyle: 'never' }]`), resolves each package's effective flat config per probe file through ESLint, and reports a pinned rule that is absent, off, below its pinned severity, or carries a different value for a pinned option key. Option keys the pin does not list are free. Because it reads the resolved config, it catches a spread preset or a later override block that weakens a pin, which a text scan of the config cannot see. `exemptProbes` (globs over the probe paths, such as `**/*.test.ts`) skips file shapes that relax a rule on purpose, and `packages`, `configFiles`, `probes` and `ciCritical` share the defaults of `eslint-config-no-warn`. Like that rule it fails closed when a config cannot be resolved, and it needs the optional `eslint` peer.
  
  The factory is not part of `RULE_FACTORIES` or `createAllRules()`, and it does nothing without `pinned`, so no existing caller sees new violations. lint-meta has no `recommended` preset.

- [#251](https://github.com/noctcore/eslint-plugins/pull/251) [`b8120a9`](https://github.com/noctcore/eslint-plugins/commit/b8120a9a6de1c5110c9577e1ef2f9cb1a78a1640) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-security-no-cancel` rule and its factory `createGithubActionsSecurityNoCancelRule`. It reports a literal `cancel-in-progress: true` (`true`, `True` or `TRUE`, quoted or not) in a workflow-level or job-level `concurrency`, written as a block or as a flow mapping, in a security scan workflow, because a newer run then cancels the scan part way and a commit can merge with no finished scan. Only workflows whose file base name matches `securityWorkflowPattern` (default `/security|sast|secrets|codeql|scan/iu`) are read. An expression value, the string form `concurrency: ${{ github.workflow }}`, and `cancel-in-progress` text outside a `concurrency` mapping are left alone. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `securityWorkflowPattern` and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees a new violation only on a security-named workflow that sets `cancel-in-progress: true`.

- [#252](https://github.com/noctcore/eslint-plugins/pull/252) [`d4327c3`](https://github.com/noctcore/eslint-plugins/commit/d4327c39e19b2435218de308c9cd1d3683d2d7cb) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-concurrency-explicit` rule and its factory `createGithubActionsConcurrencyExplicitRule`. It reports a workflow-level or job-level `concurrency` mapping, written as a block or as a flow mapping, that has no `cancel-in-progress`, because whether a newer run cancels the running one is then left to GitHub's default instead of a stated choice. A `cancel-in-progress` with any value (`true`, `false`, or a `${{ }}` expression), a `concurrency` key nested deeper than a job's own keys, and a flow mapping that wraps over several lines are left alone. The string form `concurrency: ${{ github.workflow }}-${{ github.ref }}` passes by default and is reported at both levels when `requireMappingForm: true`. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `requireMappingForm` (default `false`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees new violations on any `concurrency` mapping without `cancel-in-progress`. `github-actions-security-no-cancel` now reads `concurrency` through a shared reader, with no change in what it reports.

- [#253](https://github.com/noctcore/eslint-plugins/pull/253) [`434dc98`](https://github.com/noctcore/eslint-plugins/commit/434dc98658d4da19260da13c2759728781e0556c) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-pip-install-pinned` rule and its factory `createGithubActionsPipInstallPinnedRule`. It reports each bare package of a `pip install`, `pip3 install`, `python -m pip install`, `python3 -m pip install`, `uv pip install` or `pipx install` in a workflow `run:` step, inline or in a block, and a `>=` or `~=` range with a message that asks for `==`, because an unpinned install resolves to whatever release is newest on the day CI runs. `\` line continuations are joined, and a command stops at `&&`, `||`, `;` and `|`. Flags, the value of a flag that takes one (`-r`, `-c`, `-i`, `--index-url`, `-t` and the like), tokens with `/`, `.txt` arguments, `.`, `-e .`, and a package that is a shell variable or a `${{ }}` expression are left alone, and `pkg[extra]==1.0` and `pkg==${VAR}` count as pinned. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `installers` (replaces the default list) and `ciCritical` (default `false`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now runs it, but with `ciCritical` false by default its findings print as `[info]` lines and no project sees a new CI failure unless it passes `ciCritical: true`.

- [`a085475`](https://github.com/noctcore/eslint-plugins/commit/a085475f004662c2e008d0294e766f5508130697) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-paths-filter-permissions` rule and its factory `createGithubActionsPathsFilterPermissionsRule`. It reports a job that runs a paths-filter action (`dorny/paths-filter` by default, matched on the action name before `@`) when the job's effective `permissions:` does not grant `pull-requests` at `read` or `write`, the grant that action needs to read a pull request's changed files; without it the job fails with "Resource not accessible by integration". Permissions are resolved per job: a job-level block replaces the workflow-level one entirely, so a job that adds `contents: read` for itself loses a workflow-level `pull-requests: read`. Block mappings, single-line flow mappings, `{}`, `read-all` and `write-all` are read; a job with no `permissions:` at either level is reported as falling back to the repository default permissions. A flow mapping that wraps over several lines is left alone. It takes `filterActions` (default `['dorny/paths-filter']`), `workflowGlobs` (default `.github/workflows/*.y(a)ml`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees new violations on any filter job without `pull-requests: read`. The workflow reader also gains a per-job permissions reader, with no change in what the existing rules report.

- [#255](https://github.com/noctcore/eslint-plugins/pull/255) [`5a5fc2d`](https://github.com/noctcore/eslint-plugins/commit/5a5fc2d4106b5f344c049ff94b8d40d00831993d) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-self-hosted-fork-guard` rule and its factory `createGithubActionsSelfHostedForkGuardRule`. It reports a `runs-on` that selects the `self-hosted` label (as a scalar, a flow list, a block list, a `labels:` mapping, or a quoted literal inside an expression), or an expression listed in `selfHostedExpressions`, in a workflow triggered by `pull_request` (as `on: pull_request`, a list, or a mapping key), when the `runs-on` value does not contain the fork guard, because a pull request from a fork would then run its code on the self-hosted runner. The guard is matched as a substring of `runs-on`, ignoring whitespace. A `pull_request_target` trigger, a GitHub-hosted label, an unlisted expression and a guarded `runs-on` are left alone, and a job-level `if:` guard does not count as the guard. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`), `selfHostedExpressions` (default `[]`), `forkGuard` (default `!github.event.pull_request.head.repo.fork`) and `ciCritical` (default `true`). lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new. The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` sees a new violation on a `pull_request` workflow that runs on a self-hosted runner without the fork guard.

- [#258](https://github.com/noctcore/eslint-plugins/pull/258) [`8718f2f`](https://github.com/noctcore/eslint-plugins/commit/8718f2fd220c2f351de7c8997375e933206bc652) Thanks [@Shironex](https://github.com/Shironex)! - Add the opt-in `test-files-require-source-sibling` rule and its factory `createTestFilesRequireSourceSiblingRule`, the complement of `test-sibling-enforcement`. It reports a colocated test whose source is missing: for each test under `roots`, the longest matching entry of `testSuffixes` is removed to get the base, and the test is reported when no `<base><ext>` exists for any entry of `sourceExtensions` and, with `directoryModules`, no `<base>/index<ext>` either. A folder with no `index` file does not count as the source. Tests outside every root, names with a suffix that is not listed (`.spec.ts` by default), paths under `node_modules` or `dist`, and tests matched by `ignore` are left alone. It takes `roots` (default `['src']`, globs such as `packages/*/src` allowed), `testSuffixes` (default `['.test.ts', '.test.tsx']`), `sourceExtensions` (default `['.ts', '.tsx', '.mts', '.cts', '.js']`), `ignore` (default `[]`), `directoryModules` (default `true`) and `ciCritical` (default `true`).
  
  The factory is part of `RULE_FACTORIES` and is listed in the new `OPT_IN_RULE_IDS` export. `createAllRules()` takes a new optional argument, `createAllRules({ optIn: ['test-files-require-source-sibling'] })`, that adds named opt-in rules; a bare `createAllRules()` skips every id in `OPT_IN_RULE_IDS` and returns the same rules as before. lint-meta has no `recommended` preset. A bare `createAllRules()` call and a caller that picks factories one by one see no new violations. Code that builds the catalog by iterating `RULE_FACTORIES` or `RULE_IDS` itself (for example to drop one rule) now also builds this rule, which fails CI by default and reports any test in `src` with no source beside it, such as `src/__tests__/foo.test.ts`: filter out `OPT_IN_RULE_IDS` in that loop to keep the previous set.

### Patch Changes

- [#261](https://github.com/noctcore/eslint-plugins/pull/261) [`180da1e`](https://github.com/noctcore/eslint-plugins/commit/180da1eed55750bdeb0590e14685b4705d679e6f) Thanks [@Shironex](https://github.com/Shironex)! - Require `@noctcore/harness` `^0.6.0` (was `^0.3.0`), so a consumer that also installs the harness gets one copy instead of a second, older one nested under this package. Every harness import in the package (`IMetaRule`, `IMetaCtx`, `IViolation`, `DEFAULT_BASELINE_DIR`, `isGrandfathered`, `loadBaseline`) is unchanged in 0.6.0. The one visible change is that the default baseline directory of `file-size-ratchet` follows the harness constant, which is now `.noctcore/lint-meta/baselines`: a baseline that still lives under `.nightcore/lint-meta/baselines` is read with a deprecation warning until harness 1.0, and one present in both places is an error. Set `baselineDir` to pin a location. The README, the site and the rule description now name `.noctcore/`.
- Updated dependencies [[`b3411b3`](https://github.com/noctcore/eslint-plugins/commit/b3411b3f90a5d9224ca30a374e4fc06d4b1de18e), [`e02b49c`](https://github.com/noctcore/eslint-plugins/commit/e02b49cf13d44746345522e7357964d69e779d6d), [`3b3eeff`](https://github.com/noctcore/eslint-plugins/commit/3b3eeffc55af1c3f5ed3c41228313284eefd14e3)]:
  - @noctcore/eslint-plugin-contracts@1.2.0

## 1.1.0

### Minor Changes

- [#235](https://github.com/noctcore/eslint-plugins/pull/235) [`5af0267`](https://github.com/noctcore/eslint-plugins/commit/5af0267fe87f4927e0930e9ec4e01e691e979972) Thanks [@Shironex](https://github.com/Shironex)! - Add the `github-actions-expression-syntax` rule and its factory `createGithubActionsExpressionSyntaxRule`. It reports a `${{` immediately followed by another `{` (the `${{{name}}}` slip in an f-string or script) and a `${{` with no closing `}}`, which make GitHub reject the whole workflow before any job runs. A folded, literal, plain or quoted scalar that wraps over several lines is read as one unit, so an expression may close on a later line of the same scalar, a quoted `}}` inside an expression is string text, and a `${{` in a YAML comment is checked like any other text. It takes `workflowGlobs` (default `.github/workflows/*.y(a)ml`) and `ciCritical` (default `true`). The factory is part of `RULE_FACTORIES`, so `createAllRules()` now includes it: a caller of `createAllRules()` will see new violations on a workflow with a malformed `${{`. lint-meta has no `recommended` preset, and a caller that picks factories one by one sees nothing new.

### Patch Changes

- Updated dependencies [[`73b66b3`](https://github.com/noctcore/eslint-plugins/commit/73b66b3686fd18d5ffd4bf92415066a9497cf560), [`df85134`](https://github.com/noctcore/eslint-plugins/commit/df85134252b8c01a536821bbef10d1d5fc632b7e), [`69a2d25`](https://github.com/noctcore/eslint-plugins/commit/69a2d2586cee0296f7287ae44eb1098b68e56471), [`227e0c8`](https://github.com/noctcore/eslint-plugins/commit/227e0c822f33121c3572cbb69a4f38f9487c69c3)]:
  - @noctcore/eslint-plugin-contracts@1.1.0

## 1.0.0

### Major Changes

- [#185](https://github.com/noctcore/eslint-plugins/pull/185) [`3526608`](https://github.com/noctcore/eslint-plugins/commit/3526608ae7491e50ef7253055b97d5befd91571d) Thanks [@Shironex](https://github.com/Shironex)! - First stable release. These plugins are used by real projects and their presets follow the settled policy: `recommended` holds rules that are safe for any repo, and house conventions moved to `strict` in the plugins that have them (architecture, code-quality, contracts, react). From 1.0 on, a rule entering `recommended` or a rule's default becoming stricter is a major change, so a caret range on 1.x keeps getting fixes and new opt-in rules without surprise errors.
  
  Peer ranges stay at `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7`. Renamed options and merged rules keep their old names as deprecated aliases through 1.x.

### Minor Changes

- [#172](https://github.com/noctcore/eslint-plugins/pull/172) [`b8ae43d`](https://github.com/noctcore/eslint-plugins/commit/b8ae43d4b19c8be34e3295aba3aaadbc1cf6e419) Thanks [@Shironex](https://github.com/Shironex)! - Six repo-hygiene rules:
  
  - `github-actions-timeout-required`: every workflow job that runs steps declares a job-level `timeout-minutes` (reusable-workflow calls are exempt).
  - `eslint-override-paths-exist`: literal `files` and one-file `ignores` paths in an ESLint flat config, and the directory each `files` glob starts in, exist relative to that config.
  - `tsconfig-include-paths-exist`: literal `include` and `files` entries in a tsconfig, and the directory each glob entry starts in, exist relative to that config.
  - On the new `@noctcore/lint-meta-rules/typescript` entry point (optional peer `typescript`):
    - `no-inline-lint-disable`: no inline `eslint-disable` directive in hand-written source, read through the TypeScript parser so strings, templates, regex literals and JSX text are never mistaken for comments; generated files are skipped, and `allowWithDescription` lets a reasoned directive through.
    - `no-ts-ignore`: no `@ts-ignore` (and, unless `allowExpectError`, no `@ts-expect-error`) in any comment form tsc honours.
    - `test-file-matches-runner-include`: every test file is collected by a Vitest, Jest, Bun or Playwright runner that covers its directory; configs the rule cannot read are left alone.

- [#168](https://github.com/noctcore/eslint-plugins/pull/168) [`5b125be`](https://github.com/noctcore/eslint-plugins/commit/5b125be217976993caed9c70b56d1cf089fafaa1) Thanks [@Shironex](https://github.com/Shironex)! - Five supply-chain rules:
  
  - `noctcore-packages-current`: every installed `@noctcore/*` package (or another `scope`) is inside its declared range, so a caret on 0.x cannot hide a published minor. Offline by default; `checkRegistry: true` also compares each range with the registry's latest version, skipping an unreachable registry and ignoring a stale read right after a publish.
  - `pnpm-hardening-settings`: `pnpm-workspace.yaml` keeps `strictDepBuilds`, `blockExoticSubdeps`, `engineStrict`, `trustPolicy: no-downgrade` and a minimum release age on, every `trustPolicyExclude` entry is exact and reasoned, and nothing overrides them in `.npmrc`, `package.json` or on a command line.
  - `node-version-parity`: `.nvmrc`, the root `engines.node`, every `actions/setup-node` step and every Docker node base image agree on the Node major.
  - `banned-dependencies`: no workspace manifest declares a package you named, with your reason in the message.
  - `pnpm-override-ledger`: every pnpm override has a dated, reasoned ledger entry, a security pin targets its own first patched version, and the lockfile honours the override.

### Patch Changes

- [#155](https://github.com/noctcore/eslint-plugins/pull/155) [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5) Thanks [@Shironex](https://github.com/Shironex)! - Cap the peer ranges at what CI tests: `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7` (lint-meta-rules declares only the eslint peer). typescript-eslint 8 refuses TypeScript 7, and no CI leg runs ESLint 11 yet; a range widens once a leg proves the next major.

- [#80](https://github.com/noctcore/eslint-plugins/pull/80) [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c) Thanks [@Shironex](https://github.com/Shironex)! - Give CommonJS consumers their own type declarations. Each `exports` entry now has one `types` per condition: `import` resolves `index.d.ts` and `require` resolves `index.d.cts`, the file tsup already emitted. Before, a CommonJS TypeScript project got the ESM declarations for the `.cjs` build.
- Updated dependencies [[`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3), [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5), [`f66255f`](https://github.com/noctcore/eslint-plugins/commit/f66255f2c2b3b6de295a9159f9ec59bc345d49e3), [`14ba71c`](https://github.com/noctcore/eslint-plugins/commit/14ba71c5a23115e235edd441510ae7707e2aa9c5), [`e7d112d`](https://github.com/noctcore/eslint-plugins/commit/e7d112dedf552391ef20a267c52f7a4b02614baa), [`76b921c`](https://github.com/noctcore/eslint-plugins/commit/76b921c3796e7bf970447a4c2fcc6453a1418b38), [`fd98467`](https://github.com/noctcore/eslint-plugins/commit/fd98467ff4bb46d7cefc8d7619cc44a1d2b0edd3), [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c), [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70), [`d5db997`](https://github.com/noctcore/eslint-plugins/commit/d5db99734ce3749efe6b7e1eebe1b342e45892d9), [`3326a8d`](https://github.com/noctcore/eslint-plugins/commit/3326a8da6abc3efb0a60ec9fe59e4cd5d04c245d), [`1f57e60`](https://github.com/noctcore/eslint-plugins/commit/1f57e6027007cd4956cc9a382c915c1371f2209e), [`65a5d38`](https://github.com/noctcore/eslint-plugins/commit/65a5d38d04029b10c464ec9c64cc4e13f52147f9), [`228e15e`](https://github.com/noctcore/eslint-plugins/commit/228e15ee0a74362572dc53c847609734c479abd7), [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5), [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d), [`3526608`](https://github.com/noctcore/eslint-plugins/commit/3526608ae7491e50ef7253055b97d5befd91571d)]:
  - @noctcore/eslint-plugin-contracts@1.0.0
  - @noctcore/eslint-plugin-prisma@1.0.0

## 0.6.2

### Patch Changes

- [#49](https://github.com/noctcore/eslint-plugins/pull/49) [`91a8a6e`](https://github.com/noctcore/eslint-plugins/commit/91a8a6e9f1108f6459307c92058540cf38285691) Thanks [@Shironex](https://github.com/Shironex)! - `ui-primitive-shape` now treats its `extension` and `barrelFile` options as literal text instead of regex source, so an extension like `.c++` no longer throws and `index.ts` no longer matches `indexxts`. `prisma-method-surface`, `tenant-model-registry-parity` and `eslint-config-no-warn` strip comments and trailing slashes in linear time, so a generated client with an unclosed `/*` can no longer stall the scan.

## 0.6.1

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
- Updated dependencies [[`da6ce97`](https://github.com/noctcore/eslint-plugins/commit/da6ce97dbfa4eb3a3bb39444929276661d8857b7), [`132a0a0`](https://github.com/noctcore/eslint-plugins/commit/132a0a0dd147abe504a946b1cfd0621b6a103885), [`b25246e`](https://github.com/noctcore/eslint-plugins/commit/b25246e914911df10ab1119252cf665eaa71fb70)]:
  - @noctcore/eslint-plugin-contracts@0.7.1
  - @noctcore/eslint-plugin-prisma@0.5.1

## 0.6.0

### Minor Changes

- [#38](https://github.com/noctcore/eslint-plugins/pull/38) [`b66721d`](https://github.com/noctcore/eslint-plugins/commit/b66721d08cf8cbbbf36f507e75a77d52be27018a) Thanks [@Shironex](https://github.com/Shironex)! - Five rules on two new entry points, promoted from a production NestJS app and parameterised so any project can configure them. None is in `RULE_FACTORIES`, and each is inert until you pass the project's own names, so `createAllRules()` is unchanged and no existing consumer sees a new violation.
  
  `@noctcore/lint-meta-rules/session` fences the seam that mints a session:
  
  - `createSessionMintCallersRule` reports a call to the minting method (`mintCall`) from any file outside `allowedCallers`, so a new sign-in entry point cannot skip the gate in front of the mint.
  - `createSessionKindStampedRule` reports a mint whose options literal never mentions the principal kind (`field`, default `kind`), or a mint with delegated options in a file that never mentions it, unless the file is in `allowUnstamped`.
  - `createSessionEpochCapturedRule` reports a call into the sign-in seam (`call`) whose arguments never mention the revocation epoch (`field`, default `epoch`). Calls are found by balancing parentheses, so a one-line call is checked too.
  - `createSessionLandingDeclaredRule` reports a file that calls a door method (`doorCalls`) without a declared landing in `doors`, a door whose landing demands a return shape it lacks, a door with an unknown landing or an empty reason, and a declared door that no longer exists.
  
  `@noctcore/lint-meta-rules/trpc` adds `createIdempotencyKeyParityRule`, which reports a procedure guarded by an idempotency middleware whose client callers never send the key. The decorator and client shapes default to `nestjs-trpc` and a `trpc.<alias>.<method>` proxy, and are options.
  
  Every rule reads only `sourceGlobs` (or `routerGlobs` and `clientGlobs`), and skips a glob match that is a directory rather than failing on it.

## 0.5.0

### Minor Changes

- [#17](https://github.com/noctcore/eslint-plugins/pull/17) [`fa88b3c`](https://github.com/noctcore/eslint-plugins/commit/fa88b3c629eeab4b18bb061b3240891e9a0f68d8) Thanks [@Shironex](https://github.com/Shironex)! - Two GitHub Actions security rules, both in `RULE_FACTORIES` (so `createAllRules()` now includes them).

  `github-actions-no-template-injection` reports a `${{ }}` expression expanded into a `run:` script or an `actions/github-script` `script:` when it names attacker-controllable context: issue, PR, discussion and comment titles and bodies, head branch names, commit messages and authors, page names, and `inputs.*` (`checkInputs`, on by default; inputs declared `boolean`, `number` or `choice` are exempt). It scans workflows and composite `action.yml` files. The same expression under `env:`, `with:` or `if:` is left alone, as are `github.sha`, `matrix.*`, `secrets.*` and, unless `checkStepOutputs` is on, `steps.*.outputs.*`.

  `github-actions-least-privilege-permissions` reports a workflow with no top-level `permissions:` (unless every job declares its own), a top-level `write-all` or `read-all`, and each top-level `<scope>: write` not listed in `allowTopLevelWrite`.

  A consumer that registers every catalog rule will see new violations wherever its workflows do any of the above.

### Patch Changes

- Updated dependencies [[`7a6494e`](https://github.com/noctcore/eslint-plugins/commit/7a6494e3e9c31cd8e48e76b7365a5a45977cc5a0), [`b117f78`](https://github.com/noctcore/eslint-plugins/commit/b117f78616e798aaae7dffc730bef3c8cc56d8a1)]:
  - @noctcore/eslint-plugin-prisma@0.5.0
  - @noctcore/eslint-plugin-contracts@0.7.0

## 0.4.2

### Patch Changes

- Updated dependencies [[`2f0ab61`](https://github.com/noctcore/eslint-plugins/commit/2f0ab6132241ae12c5c6793ee1829f64d1fd6ffc)]:
  - @noctcore/eslint-plugin-prisma@0.4.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`bd6d25e`](https://github.com/noctcore/eslint-plugins/commit/bd6d25e7a0a0d46bd62b331d52acaf890171c429), [`bc5d82f`](https://github.com/noctcore/eslint-plugins/commit/bc5d82ff4871f2b865aaf0441516f73a58324fc6)]:
  - @noctcore/eslint-plugin-contracts@0.6.0
  - @noctcore/eslint-plugin-prisma@0.3.1

## 0.4.0

### Minor Changes

- [`a417950`](https://github.com/noctcore/eslint-plugins/commit/a41795036482b6ec58eb56ce3593e7bdd4def144) Thanks [@Shironex](https://github.com/Shironex)! - Add three stronger config checks on two new entry points, each parameterised for any project.

  - `@noctcore/lint-meta-rules/resolved-config`: `createEslintConfigNoWarnRule` resolves each package's effective ESLint config with `calculateConfigForFile` and reports any rule that resolves to `warn`, including a severity a spread preset injects, which the text scan of `no-warn-severity` cannot see. It fails closed on a config that cannot be resolved, including one that breaks for a single file shape.
  - `@noctcore/lint-meta-rules/prisma`: `createTenantModelRegistryParityRule` derives the tenant-bearing models from the Prisma schema and asserts the runtime scope map, the injected exemption registry and the tenant rules' resolved `tenantModels` / `handScopedModels` options all agree, so a new tenant-scoped model cannot ship without the guardrails learning about it. `createPrismaMethodSurfaceRule` asserts the Prisma reads and writes the rules police are exactly the generated client's `<Model>Delegate` methods, so a Prisma upgrade cannot add an unguarded method.

  The resolved-config checks are async and need `@noctcore/harness` 0.3.0 (`runAsync`) and the optional `eslint` peer. The package now depends on `@noctcore/eslint-plugin-prisma` for the shared method sets, schema parser and registry reconciliation.

### Patch Changes

- Updated dependencies [[`45e85e4`](https://github.com/noctcore/eslint-plugins/commit/45e85e4fe5cdfe75646fb6cb09adc63a56296644)]:
  - @noctcore/eslint-plugin-prisma@0.3.0

## 0.3.0

### Minor Changes

- [`9b9d078`](https://github.com/noctcore/eslint-plugins/commit/9b9d078290f0ff4a8d8b0ca221bd867f186ca2c6) Thanks [@Shironex](https://github.com/Shironex)! - New: `createTranslationDeadKeysRule`, a whole-program dead translation-key check, on a new entry
  point `@noctcore/lint-meta-rules/i18n`.

  Dead-key detection cannot be sound as an ESLint rule: a per-file rule never sees every call site, and
  keys flow as data. This lint-meta factory walks every configured source file once, resolves call
  sites with the same visitor and catalog loader as `noctcore-contracts/translation-key-exists`, and
  also counts every string literal, template literal and `+` chain in the source as a possible key. It
  reports only keys that no call names and no string spells, and it reports no dead key at all when a
  source file cannot be analysed. Configure it with catalog locations and source globs; there are no
  built-in paths. Blind spots are listed in `docs/rules/translation-dead-keys.md`.

  The main entry point is unchanged and still never loads ESLint. The `i18n` entry needs the optional
  peers `eslint` (>= 9) and `@typescript-eslint/parser`.

  `@noctcore/eslint-plugin-contracts` now exports the i18n building blocks behind
  `translation-key-exists` (`createTranslationVisitor`, `catalogsForNamespace`, `catalogHasKey`,
  `catalogHasPrefix`, `translationSettingsOf`, `TRANSLATION_DEFAULTS` and their types), so the two
  checks share one implementation. Export-only: no rule behaviour changes.

### Patch Changes

- [`d1a1d2c`](https://github.com/noctcore/eslint-plugins/commit/d1a1d2c1a48b62c38138e5b7fa502e64b3533242) Thanks [@Shironex](https://github.com/Shironex)! - Test-only: the five CI-hygiene rules (`github-actions-sha-pinned`, `github-actions-runner-pinned`,
  `service-image-digest-pin`, `dockerfile-base-image-digest-pin`, `security-scanner-version-parity`)
  now also run against a real temp directory containing `.github/workflows/` and `.devcontainer/`,
  through the real `harness lint-meta` CLI under Bun. The fake-context tests could not catch the Bun
  dot-directory glob bug fixed in `@noctcore/harness` 0.3.0; these do. All five fail on harness 0.2.0
  (including the false "no workflow pins" report that hid a real 8.19.0 vs 8.18.0 drift) and pass on
  0.3.0. No runtime change.
- Updated dependencies [[`9b9d078`](https://github.com/noctcore/eslint-plugins/commit/9b9d078290f0ff4a8d8b0ca221bd867f186ca2c6)]:
  - @noctcore/eslint-plugin-contracts@0.5.0

## 0.2.0

### Minor Changes

- [`ce31932`](https://github.com/noctcore/eslint-plugins/commit/ce319327645396110d272864c7e09472cbfc06da) Thanks [@Shironex](https://github.com/Shironex)! - Add five CI-hygiene rule factories (category `ci`): `createGithubActionsShaPinnedRule`, `createGithubActionsRunnerPinnedRule`, `createServiceImageDigestPinRule`, `createDockerfileBaseImageDigestPinRule` and `createSecurityScannerVersionParityRule`. Each project-specific constant (workflow and Dockerfile/compose globs, skip dirs, the floating-label pattern, the unpinned-image exemption list, and the scanner name, variables and hook path) is a factory option with a default.

### Patch Changes

- [`d8c271a`](https://github.com/noctcore/eslint-plugins/commit/d8c271aa57b13361793356329f3361aaa2ef8b06) Thanks [@Shironex](https://github.com/Shironex)! - Bump the `@noctcore/harness` dependency range to `^0.2.0`. No consumed API changed (types and runtime exports used by this package — `IMetaRule`, `IViolation`, `IMetaCtx`, `DEFAULT_BASELINE_DIR`, `isGrandfathered`, `loadBaseline` — are unchanged between harness 0.1.0 and 0.2.0); this only widens the resolvable dependency range.

- [`7feaab7`](https://github.com/noctcore/eslint-plugins/commit/7feaab74f3fb393d6d1976640fa79478f7975fea) Thanks [@Shironex](https://github.com/Shironex)! - Require `@noctcore/harness` `^0.3.0`.

  This is a correctness bump, not housekeeping. Harness 0.3.0 fixes `ctx.glob`, which
  under Bun returned an empty list for any dot-directory segment, including a fully
  literal `.github/workflows/ci.yml`. Four of this package's CI-hygiene rules glob
  exactly that path by default, so on harness 0.2.0 under Bun they reported nothing at
  all, and `security-scanner-version-parity` reported a false violation while hiding a
  real scanner drift.

  A caret range on a `0.x` version never crosses the minor, so `^0.2.0` could not pick
  the fix up on its own.
