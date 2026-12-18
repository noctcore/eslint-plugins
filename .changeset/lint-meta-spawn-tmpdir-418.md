---
'@noctcore/lint-meta-rules': minor
---

Two new opt-in rules on the `@noctcore/lint-meta-rules/typescript` entry: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir`.

Behaviour change: none. Both are on a sub-entry that `createAllRules()` never builds, and neither is in `recommended`-style defaults, so a project that spreads the defaults sees no new violation. Both need the optional peer `typescript`.

`spawn-cmd-shim-safe` flags a JS or TS file that starts a package manager or a `node_modules/.bin` CLI by name with `spawn`, `spawnSync`, `execFile` or `execFileSync` (`pnpm`, `npx`, `npm`, `yarn`, `corepack`, `tsx`, `turbo` and any installed CLI by default), including through a same-file `const` or a local wrapper function. On Windows each of those is a `.cmd` shim that Node cannot start without a shell. It leaves alone a program from a helper you name in `helpers` (for example `spawnPlan`), `process.execPath` with a JS entry, a real executable, and a spawn with an explicit `shell` option whose program and arguments are all string literals.

`tests-write-only-under-tmpdir` flags an `fs` or `fs/promises` write, remove or create call (`writeFile`, `mkdir`, `rm`, `cp` and the rest, with their `Sync` forms) in a test file whose path visibly starts at `process.cwd()`, `import.meta.dirname`, `__dirname` or a function named in `repoRootHelpers`. A path through `os.tmpdir()` or `mkdtemp`, and any path it cannot resolve, is left alone. Fixture copies built from the repo are exempted with `allowedFiles` or `allowedPaths`.

`node-version-parity` reads global `ARG` defaults in a Dockerfile `FROM`. `ARG BASE=node:22-alpine` then `FROM $BASE` (or `${BASE}`, `${BASE:-node:22}`, `${REGISTRY}/node:${NODE_VERSION}-slim`) is now judged as the image it names: a node image on another major is reported with its resolved name, and one on the right major, or a non-node image, passes. A variable with no default is still reported as unresolvable (always when it mentions node, and under `reportUnresolvableFrom` otherwise). This only removes false positives from `reportUnresolvableFrom` and the node-mentioning case, and can surface a real mismatch an unresolved variable used to hide. The three other gaps in the issue (a deleted version file, a `setup-node` expression) were already options: `requireVersionFile` and `allowExpressionNodeVersion: false`.

Action needed: none to upgrade. To adopt a rule, create it with its options and add it to your registry; see each rule's page.

Docs: /rules/lint-meta-rules/spawn-cmd-shim-safe/
