---
'@noctcore/lint-meta-rules': minor
---

Two new opt-in rules on the `@noctcore/lint-meta-rules/typescript` entry: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir`.

Behaviour change: none. Both are on a sub-entry that `createAllRules()` never builds, and neither is in `recommended`-style defaults, so a project that spreads the defaults sees no new violation. Both need the optional peer `typescript`.

`spawn-cmd-shim-safe` flags a JS or TS file that starts a package manager or a `node_modules/.bin` CLI by name with `spawn`, `spawnSync`, `execFile` or `execFileSync` (`pnpm`, `npx`, `npm`, `yarn`, `corepack`, `tsx`, `turbo` and any installed CLI by default), including through a same-file `const` or a local wrapper function. On Windows each of those is a `.cmd` shim that Node cannot start without a shell. It leaves alone a program from a helper you name in `helpers` (for example `spawnPlan`), `process.execPath` with a JS entry, a real executable, and a spawn with an explicit `shell` option whose program and arguments are all string literals.

`tests-write-only-under-tmpdir` flags an `fs` or `fs/promises` write, remove or create call (`writeFile`, `mkdir`, `rm`, `cp` and the rest, with their `Sync` forms) in a test file whose path visibly starts at `process.cwd()`, `import.meta.dirname`, `__dirname` or a function named in `repoRootHelpers`. A path through `os.tmpdir()` or `mkdtemp`, and any path it cannot resolve, is left alone. Fixture copies built from the repo are exempted with `allowedFiles` or `allowedPaths`.

`node-version-parity` needs no change: its three gaps (a `FROM $BASE` that names no node image, a deleted version file while other places pin a version, and a `setup-node` `node-version` written as an expression) already report behind the `reportUnresolvableFrom`, `requireVersionFile` and `allowExpressionNodeVersion: false` options, so a consumer can set those and drop a local copy.

Action needed: none to upgrade. To adopt a rule, create it with its options and add it to your registry; see each rule's page.

Docs: /rules/lint-meta-rules/spawn-cmd-shim-safe/
