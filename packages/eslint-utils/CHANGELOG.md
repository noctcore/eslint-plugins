# @noctcore/eslint-utils

## 0.4.0

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Minor Changes

- Add `findVariable`, `getInnermostScope` and `variableOf`, drop-ins for the `ASTUtils` scope lookups that index each scope's children once instead of scanning them on every lookup. ([#453](https://github.com/noctcore/eslint-plugins/pull/453))

### Patch Changes

- Resolve names through the indexed `findVariable` in the path containment proofs and the security rules, so files with many top-level handlers stay near-linear. ([#454](https://github.com/noctcore/eslint-plugins/pull/454))

- A containment check against a member of an object (`cfg.root`, a walked array) no longer counts when that member can change before the test, and a broad base read through a literal is refused. ([#436](https://github.com/noctcore/eslint-plugins/pull/436))

  **Behaviour change:** `require-path-containment` (security) and `no-renderer-setting-to-fs` (electron), both in `recommended`, report again where a containment check relied on one of the shapes below, so a project that spreads `recommended` may see new errors.

- Cache per-variable reference scans and root `through` write names so `require-path-containment` scales near-linearly when many handlers share a module-level binding. ([#447](https://github.com/noctcore/eslint-plugins/pull/447))

## 0.3.1

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.

- [#405](https://github.com/noctcore/eslint-plugins/pull/405) [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f) Thanks [@Shironex](https://github.com/Shironex)! - A containment base is judged through every write that can still run when the test does. An earlier write, a write in a branch or a closure, or another name that holds that binding no longer lets the test pass, including when `path.relative` is stored and the base was set to `/` or to another directory. What the write stores does not matter. A destructured alias is that same name (`const [b] = [a]`, `const { b } = { b: a }`). A destructuring whose initializer is missing, or whose pattern cannot be read, is not a settled base. A `let` or `var` in a function or module that calls `eval` directly, or that has a `with`, is not settled either, even with no assignment in the file. A `const` is not affected by that. A parameter is treated as a fixed base; a caller that passes a setting-derived directory is not followed. A member write (`o.c = '/'`) and a destructured literal (`const [b] = ['/']`) are not followed. A `for...of` or `for...in` variable is the collection it walks, and a `for...of` of an array literal in the loop head is a base only when every element is (a broad literal inside a named array is not looked for).
  
  In the electron rule, a base built from the setting is not a fixed directory for an ordinary containment check. That includes `path.dirname(setting)`, `setting.slice(...)`, a `const` that holds either, a destructured copy (`const [b] = [path.dirname(setting)]`, `const { b } = { b: path.dirname(setting) }`), `await path.dirname(setting)`, a tagged template (`` String.raw`${setting}` ``), `new URL(setting).pathname`, and a local helper that returns one (`const baseOf = () => path.dirname(setting)`). A shape the walk does not handle still counts when a name inside it is reached by the setting or cannot be resolved.
  
  Reports removed: none.

## 0.3.0

### Minor Changes

- [#284](https://github.com/noctcore/eslint-plugins/pull/284) [`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3) Thanks [@Shironex](https://github.com/Shironex)! - `NoctcoreRuleDocs` accepts three optional fields, `cwe` (CWE ids as `CWE-<n>`), `owasp` (OWASP Top 10 ids as `A<nn>:<year>`) and `securitySeverity` (a CVSS-like score from 0 to 10), so a rule built with `makeCreateRule` can declare the weakness it reports. Nothing reads them at lint time.

- [#385](https://github.com/noctcore/eslint-plugins/pull/385) [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f) Thanks [@Shironex](https://github.com/Shironex)! - New `fsPathSinks` table, shared by the rules that follow a value into an `fs` path: `fsPathSink(name)` returns the row for an fs function name (`readFile`, `rmSync`, `rename`) or null when the function takes no path, with the indexes of its path arguments (`paths`), what the argument is (`takes`: `path`, the `prefix` of `mkdtemp`, the `pattern` of `glob`, with `fsArgumentLabel(row)` for a report), whether it acts on a directory as well as a file (`directory`), the operation it belongs to and the forms Node has under that name (`callback`, `sync`, `promises`). `FS_PATH_SINKS` is the whole table, `FS_MODULE_SPECIFIERS` lists the module specifiers the functions come from (`fs`, `node:fs`, `original-fs`, `fs/promises`, `node:fs/promises`) with the namespace each one is, and `FS_PROMISES_MEMBER` names `fs.promises`. Also exported: the `FsPathSink`, `FsForm` and `FsArgumentKind` types. Only positional arguments are listed: the `cwd` option of `glob` is not. A lookup is by name alone: the forms are listed for reference, not checked against the namespace a call uses.

- [#385](https://github.com/noctcore/eslint-plugins/pull/385) [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9) Thanks [@Shironex](https://github.com/Shironex)! - New `isContainmentTestedResult(call, context)` in the `pathContainment` helpers: true when the result of a call (a `realpath`) is kept in a `const` of its own and a containment test of that binding decides something, either a later read of it that runs only when the test passed or an `if` that exits when the result is outside the base and follows the declaration as a statement of the same block. Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it. The rules that read `realpath` as an fs sink use it to tell the call that checks a path against symbolic links from a use of the path. A result held in a `let`, destructured, built on (`realpath(p) + tail`) or tested only in another function gives false. New `isFixedValue(node, sourceCode, isUntrusted)`: true when a value is fixed text the author wrote, read through its bindings, so nothing an untrusted source produced can be in it. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread. The fs table also has a row for `mkdtempDisposable` (`fs.mkdtempDisposableSync`, `fsPromises.mkdtempDisposable`).

- [#366](https://github.com/noctcore/eslint-plugins/pull/366) [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c) Thanks [@Shironex](https://github.com/Shironex)! - New `pathContainment` helpers, shared by the rules that accept a checked path: `isContainedBefore` tells whether a containment test decides that a sink runs (an `if` that exits when the path is outside, or an `if`, `?:`, `&&` or `||` around the sink, read through `!` and `const` booleans, in the function that holds the sink), with `isGuardedByBranchBefore`, `isGuardedByLogicalBefore`, `isAssertedBefore`, `containmentGuard`, `failsOutside` and `holdsInside` as its parts. The tests are `startsWith` against a base that ends in a separator, a `path.relative` result refused when it climbs and when it is absolute, and a configured guard call (relative refusals pair up only when they read the same binding, or inline `path.relative(...)` calls with the same argument tokens (string text as written) whose arguments read no member, call, await or write nothing, and name no binding written after its declaration); a base every path is under (`'/'`, `''`, `'.'`, `path.sep`, `process.cwd()`, `path.resolve()`) is refused (`isBroadBase`). Also exported: `isExitGuard`, `PathContainmentContext`, `singleInitializer`, `isProcessCwd`, `endsInSeparator` and `isStartsWithBase`.

### Patch Changes

- [#385](https://github.com/noctcore/eslint-plugins/pull/385) [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf) Thanks [@Shironex](https://github.com/Shironex)! - The `pathContainment` matcher reads the base of a containment test more strictly, and one case less strictly:
  
  - Inline `path.relative(base, full)` refusals pair up only when the call cannot differ from one evaluation to the next. A name that is converted on the way (`` `${base}/sub` ``, `base + '/sub'`, `[base]`, `-base`) has to hold a primitive: a `const` (or a `let` never written) initialised to a literal that is not a regex, a template, an operator result, `String(x)`, `process.cwd()`, `path.sep`, a `path` function that returns a string or a boolean, `__dirname`, `__filename` or `import.meta.dirname`. `process.env.NAME` (also with `||` or `??` and a string) and the result of a function known to return a string whose callee is bound to the real module by an import or a `require` (`path.*`, `os.tmpdir()`, `os.homedir()`, `fileURLToPath(...)`, Electron's `app.getPath(...)`) count too. An object's `toString` or `valueOf` is author code that may answer differently each time, and a parameter, an import of unknown type, any other call result or an undeclared name is not known to be a primitive, so those no longer pair. A name handed to `path.relative` as it is needs no such proof, since `path.relative` throws on anything but a string.
  - A global (an undeclared name, a name the environment declares, or a `var` or function at the top of a script) also counts as written when the file writes it through the global object: `globalThis.NAME = x`, `window.NAME++`, `delete global.NAME`, a destructuring into it, a write under a key that is not fixed (`globalThis[key] = x`), and every use of `globalThis`, `global`, `window`, `self` or `frames` that is not on a short list of reads: handed to a call, spread or stored (`Object.assign(globalThis, o)`, `Object.defineProperty(window, name, d)`), one side of `||`, `??` or `?:` (`(w || globalThis).NAME = x`), a default value (`g = globalThis`). A file that names the global `eval` or `Function` may write any global too (`(0, eval)('this').NAME = x`). The reads that write nothing: a member under a fixed key that is not written (`window.location`, `globalThis.fetch(url)`), `typeof window`, a comparison, and a `const` that holds the global object, which is followed the same way (`const g = globalThis; g.NAME = x`). A function counts as bound to the real module only through the global `require` (not a local function of that name) or an import, and not when the file writes a member of that module binding (`os.tmpdir = () => x`). A `this` outside a class may be the global object: its member writes count, also through `const self = this`, but handing it on (`EventEmitter.call(this)`) does not.
  - A binding declared more than once counts as written.
  - `isBroadBase` also refuses a base built only from broad parts: a template or a `+` of them (`` `${process.cwd()}` ``, `process.cwd() + '/'`), `path.join()`, `path.join` / `path.resolve` / `path.normalize` of them (`path.resolve('.')`, `path.join(process.cwd())`), and text whose every segment is empty or `.` (`'./'`, `'/.'`). It takes an optional fourth argument, the expression the base is read in: a `let` whose other writes can only run after that expression (as defined under "Reports removed") is then read through its initializer, so `let base = '/'` written again after the test is still `'/'` when the test runs.
  
  Reports removed: a write to a base binding that can only run after the test no longer stops inline refusals from pairing: `let b = BASE; if (<three refusals of path.relative(b, full)>) return; read(full); b = 'x';` is now accepted. Text order is not run order (a later `case` test runs before an earlier `default` body, an initializer before the pattern default beside it), so a write to a base binding counts as later only when it sits in a later statement of the block (or program) that holds the statement with the test, in the same function and not in a closure, with no loop around that block, in a function that names no `eval`, `with` or `arguments`, and the binding is declared in that function. Every other write still counts: before or inside the statement of the test, in a `case` test or among the statements of a `case`, in a `finally`, in another branch, in a closure, in a loop, to a binding of an outer function or of a script's global scope.

## 0.2.0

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

- [#165](https://github.com/noctcore/eslint-plugins/pull/165) [`bd8ee6a`](https://github.com/noctcore/eslint-plugins/commit/bd8ee6afedd488ed8f582c0d3d9293db44cca7a7) Thanks [@Shironex](https://github.com/Shironex)! - Add `calleeName(callee)`: the called name of a callee (`mask` for `utils.mask(x)`, `this.audit.mask(x)` or `make().mask(x)`), or null for computed access. The observability and security plugins use it in place of their own copies.

- [#178](https://github.com/noctcore/eslint-plugins/pull/178) [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70) Thanks [@Shironex](https://github.com/Shironex)! - Repo-relative file globs now match. ESLint passes rules the absolute filename, and every file-scope option (`allowIn`, `allowedFiles`, `ignorePaths`, `ignore`, `include`, `allow` on barrels, `files`) anchored its globs on that absolute path, so a glob written like a flat-config `files` entry, such as `apps/server/**`, silently never matched. Only `**/`-prefixed globs worked.
  
  `@noctcore/eslint-utils` adds `fileMatchesAnyGlob(filename, globs, cwd)`, which tries a glob against the absolute path, the path relative to `context.cwd` and the path relative to the workspace root (the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`), plus `findRepoRoot`, `fileScopeCandidates`, `relativeInside` and `ROOT_MARKERS`. Every rule that takes file globs now uses it; prisma already matched the root-relative path and now also matches the cwd-relative one.
  
  What a consumer sees: `**/`-prefixed globs behave exactly as before. A relative glob that never matched now does, so an allowlist exempts the files it names (fewer reports), and an opt-in scope such as async-safety `no-shared-mutable-module-state` `include`, architecture `colocated-test-required` `include`, react `enforce-context-consumption` `files` or the prisma soft-delete `files` now arms the rule on the files it names (possibly new reports). A project that spreads `recommended` with default options sees no change.

- [#181](https://github.com/noctcore/eslint-plugins/pull/181) [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5) Thanks [@Shironex](https://github.com/Shironex)! - The three fetch rules now take one shared wrapper list under one option name, `fetchCallees`, so a project declares its fetch wrapper once and passes the same list to all of them:
  
  ```js
  const fetchCallees = ['fetch', 'http.fetchWithCsrfRetry'];
  // async-safety/require-fetch-timeout, contracts/fetch-must-check-ok,
  // security/no-user-controlled-fetch-url: ['error', { fetchCallees }]
  ```
  
  An entry is a string (`'http.fetchWithRetry'`: the last segment is the method, the rest is the receiver as written) or an object (`{ object: 'axios', name: 'get', urlArgument: 0, urlProperty: 'url' }`). The URL position is read only by the security rule.
  
  - async-safety `require-fetch-timeout`: new `fetchCallees`; `callees` is a deprecated alias kept through 1.x (both lists are combined). The global `fetch` is still always checked. A wrapper rooted at `this` (`this.api.get`) can now be listed.
  - contracts `fetch-must-check-ok`: new `fetchCallees`; `fetchFunctions` is a deprecated alias kept through 1.x (both lists are combined; with neither set the default is still `['fetch']`).
  - security `no-user-controlled-fetch-url` and `no-user-controlled-redirect`: `fetchCallees` and `redirectCallees` now also accept the string form.
  
  Nothing breaks and the defaults are unchanged, so a project that spreads `recommended` sees no new reports. `@noctcore/eslint-utils` adds `matchFetchCallee`, `normalizeFetchCallees`, `toFetchCalleeSpec`, `fetchCalleeText`, `fetchCalleesSchema`, `fetchCalleeEntrySchema` and the `FetchCalleeSpec` / `FetchCalleeEntry` types.

- [#156](https://github.com/noctcore/eslint-plugins/pull/156) [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d) Thanks [@Shironex](https://github.com/Shironex)! - `@noctcore/eslint-utils` now holds the helpers the plugins had copied: `matchesAnyGlob` / `globToRegExp` / `toPosixPath`, `createFileCache` (an mtime-keyed file cache), `calleePath`, `runnerName`, `enclosingFunction` / `isFunctionNode`, `walkSome` / `forEachDescendant`, `isSelfOrAncestor`, `unwrapTypeWrappers`, `isStaticMemberAccess`, and the logger-call detection from the observability plugin. The plugins use them instead of their own copies.
  
  Rule behaviour is unchanged, with one widening of glob syntax: every file-scope option now takes `{a,b}` alternation with wildcards and nesting inside. Before, async-safety and architecture treated braces as literal characters, and react, code-quality and prisma treated wildcards inside braces as literal characters; no real path contains those, so only patterns that could never match before are affected.

### Patch Changes

- [#155](https://github.com/noctcore/eslint-plugins/pull/155) [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5) Thanks [@Shironex](https://github.com/Shironex)! - Cap the peer ranges at what CI tests: `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7` (lint-meta-rules declares only the eslint peer). typescript-eslint 8 refuses TypeScript 7, and no CI leg runs ESLint 11 yet; a range widens once a leg proves the next major.

- [#80](https://github.com/noctcore/eslint-plugins/pull/80) [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c) Thanks [@Shironex](https://github.com/Shironex)! - Give CommonJS consumers their own type declarations. Each `exports` entry now has one `types` per condition: `import` resolves `index.d.ts` and `require` resolves `index.d.cts`, the file tsup already emitted. Before, a CommonJS TypeScript project got the ESM declarations for the `.cjs` build.

## 0.1.2

### Patch Changes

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

## 0.1.1

### Patch Changes

- [`3166c84`](https://github.com/noctcore/eslint-plugins/commit/3166c8468dcfa29e6c964aa3d0035461b2420e6a) Thanks [@Shironex](https://github.com/Shironex)! - `makeCreateRule` now points every rule's `meta.docs.url` at its rendered page on the docs site,
  `https://noctcore.github.io/eslint-plugins/rules/<plugin>/<rule>/`, instead of the raw Markdown
  file on GitHub. Plugins import `makeCreateRule` at runtime (it is not bundled into their `dist`),
  so consumers pick up the new links as soon as this version resolves in their install; the plugins
  themselves do not need a rebuild or a republish.
