---
'@noctcore/lint-meta-rules': minor
---

Two new opt-in rules on the `@noctcore/lint-meta-rules/typescript` entry: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir`.

Behaviour change: `spawn-cmd-shim-safe` and `tests-write-only-under-tmpdir` change nothing for a project on the defaults, because both are on a sub-entry that `createAllRules()` never builds. `node-version-parity` does run in a bare `createAllRules()` (and fails CI by default), and a Dockerfile that was reported before as unresolvable can now report a real Node major mismatch (see below). Both new rules need the optional peer `typescript`.

`spawn-cmd-shim-safe` flags a JS or TS file that starts a package manager or a `node_modules/.bin` CLI by name with `spawn`, `spawnSync`, `execFile` or `execFileSync` (`pnpm`, `npx`, `npm`, `yarn`, `corepack`, `tsx`, `turbo` and any installed CLI by default), including through a same-file `const` or a local wrapper function. Only the functions of `child_process` count (named, renamed, namespace or required): cross-spawn, nano-spawn, execa and pty spawns are not reported. On Windows each of those is a `.cmd` shim that Node cannot start without a shell. It leaves alone a program from a helper you name in `helpers` (for example `spawnPlan`), `process.execPath` with a JS entry, a real executable, and a spawn with an explicit `shell` option whose program and arguments are all string literals.

`tests-write-only-under-tmpdir` flags an `fs` or `fs/promises` write, remove or create call (`writeFile`, `mkdir`, `rm`, `cp` and the rest, with their `Sync` forms) in a test file whose path visibly starts at `process.cwd()`, `import.meta.dirname`, `__dirname` or a function named in `repoRootHelpers`. A path through `os.tmpdir()` or `mkdtemp`, and any path it cannot resolve, is left alone. Fixture copies built from the repo are exempted with `allowedFiles` or `allowedPaths`.

`node-version-parity` reads global `ARG` defaults in a Dockerfile `FROM`. `ARG BASE=node:22-alpine` then `FROM $BASE` (or `${BASE}`, `${BASE:-node:22}`, `${REGISTRY}/node:${NODE_VERSION}-slim`) is now judged as the image it names: a node image on another major is reported with its resolved name, and one on the right major, or a non-node image, passes. A variable with no default is still reported as unresolvable (always when it mentions node, and under `reportUnresolvableFrom` otherwise). Docker's `${NAME:-word}`, `${NAME-word}`, `${NAME:+word}` and `${NAME+word}` forms are read exactly as Docker defines them, and a backslash-escaped dollar stays literal. This only removes false positives from `reportUnresolvableFrom` and the node-mentioning case, and can surface a real mismatch an unresolved variable used to hide. The other two gaps in the issue (a deleted version file, a `setup-node` expression) were already options: `requireVersionFile` and `allowExpressionNodeVersion: false`.

Action needed: if `node-version-parity` now reports `FROM node:20...` for an `ARG BASE=node:20-slim` and `FROM $BASE` while your `.nvmrc` says 22, align the ARG default with the version file (the build already used that default unless a `--build-arg` overrides it). Nothing else is needed to upgrade. To adopt a new rule, create it with its options and add it to your registry; see each rule's page.

Docs: /rules/lint-meta-rules/spawn-cmd-shim-safe/
