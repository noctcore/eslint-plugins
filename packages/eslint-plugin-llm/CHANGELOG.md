# @noctcore/eslint-plugin-llm

## 0.1.6

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Patch Changes

- Resolve names through the indexed `findVariable` from `@noctcore/eslint-utils`, so files with many top-level declarations lint faster. ([#456](https://github.com/noctcore/eslint-plugins/pull/456))

- Updated dependencies: `@noctcore/eslint-utils@0.4.0`

## 0.1.5

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01), [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f)]:
  - @noctcore/eslint-utils@0.3.1

## 0.1.4

### Patch Changes

- [#385](https://github.com/noctcore/eslint-plugins/pull/385) [`a15ba6c`](https://github.com/noctcore/eslint-plugins/commit/a15ba6ce8af951841318ee58f47c9b0de6111890) Thanks [@Shironex](https://github.com/Shironex)! - `no-llm-output-to-sink` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share, so model output reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). Electron's `original-fs` counts as `fs`. One exception keeps the usual symbolic link check quiet: a `realpath` call whose result is kept in a `const` and tested for containment against a base the model did not write (`if (!real.startsWith(base + path.sep)) throw ...`, or a `path.relative` result refused when it climbs and when it is absolute) is not reported; a `realpath` whose result is not tested is. The base has to be fixed text the author wrote, read through its bindings. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed, and the `realpath` call is reported: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread. Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it, and the call is reported. The report says "the prefix argument" for `mkdtemp` and "the pattern argument" for `glob`; the `cwd` option of `glob` is not read. No report is removed.

- [#367](https://github.com/noctcore/eslint-plugins/pull/367) [`8e17949`](https://github.com/noctcore/eslint-plugins/commit/8e1794911d3c00021e075e9d78433da893632603) Thanks [@Shironex](https://github.com/Shironex)! - `no-llm-output-to-sink` reads the text before model output in a `fetch` URL the way the URL parser does. Output after only spaces or control characters (`` fetch(` ${text}`) ``), after a lone `/` followed by a tab or a line break, after `https:///` or `////` with no host closed yet, or after relative text it can finish into a scheme that leaves the origin, runs script or opens an operating system protocol handler (`` fetch(`h${text}`) `` with `text = 'ttps://evil.com'`, `` fetch(`ms-${text}`) ``) is now reported.

- [#382](https://github.com/noctcore/eslint-plugins/pull/382) [`22f0a4f`](https://github.com/noctcore/eslint-plugins/commit/22f0a4fa0af930c348d6fad71fb0eb330fe7364b) Thanks [@Shironex](https://github.com/Shironex)! - `no-llm-output-to-sink` knows more protocol handlers for the URL of `fetch`: application handlers such as `steam`, `zoommtg`, `jnlp`, `microsoft-edge`, `slack`, `mailto`, `tel`, `ssh` and `vnc`, and every scheme that starts with `ms-`. Relative text the model output can finish into one of them (`` fetch(`steam${text}`) ``) is now reported. The list is the one `@noctcore/eslint-plugin-security` uses.
- Updated dependencies [[`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3), [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f), [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9), [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c), [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf)]:
  - @noctcore/eslint-utils@0.3.0

## 0.1.3

### Patch Changes

- [#155](https://github.com/noctcore/eslint-plugins/pull/155) [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5) Thanks [@Shironex](https://github.com/Shironex)! - Cap the peer ranges at what CI tests: `eslint >=9.0.0 <11` and `typescript >=5.0.0 <7` (lint-meta-rules declares only the eslint peer). typescript-eslint 8 refuses TypeScript 7, and no CI leg runs ESLint 11 yet; a range widens once a leg proves the next major.

- [#80](https://github.com/noctcore/eslint-plugins/pull/80) [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c) Thanks [@Shironex](https://github.com/Shironex)! - Give CommonJS consumers their own type declarations. Each `exports` entry now has one `types` per condition: `import` resolves `index.d.ts` and `require` resolves `index.d.cts`, the file tsup already emitted. Before, a CommonJS TypeScript project got the ESM declarations for the `.cjs` build.

- [#106](https://github.com/noctcore/eslint-plugins/pull/106) [`1f57e60`](https://github.com/noctcore/eslint-plugins/commit/1f57e6027007cd4956cc9a382c915c1371f2209e) Thanks [@Shironex](https://github.com/Shironex)! - The `recommended` config object now has a `name` (`noctcore-<plugin>/recommended`), so the ESLint config inspector and config error messages show which block it is instead of an anonymous one. Nothing else about the preset changes.
- Updated dependencies [[`5370208`](https://github.com/noctcore/eslint-plugins/commit/5370208686ef812a0387e89ebb5a794adb6d7dd3), [`4e1129f`](https://github.com/noctcore/eslint-plugins/commit/4e1129f70f9449f4feee9dca6228f2d6432393c5), [`6ef2434`](https://github.com/noctcore/eslint-plugins/commit/6ef2434bae1749d4d0ef5c8368cd8e762ba2a91c), [`bd8ee6a`](https://github.com/noctcore/eslint-plugins/commit/bd8ee6afedd488ed8f582c0d3d9293db44cca7a7), [`663c5dd`](https://github.com/noctcore/eslint-plugins/commit/663c5ddb58c9b93449d2e673715f2f7133563a70), [`a935769`](https://github.com/noctcore/eslint-plugins/commit/a935769c3895387adcdd7bdaddd8354c7f3559b5), [`e6bfa65`](https://github.com/noctcore/eslint-plugins/commit/e6bfa651c1e9ed13907f2388ce9cd2ea9622a80d)]:
  - @noctcore/eslint-utils@0.2.0

## 0.1.2

### Patch Changes

- [#46](https://github.com/noctcore/eslint-plugins/pull/46) [`59c6c1f`](https://github.com/noctcore/eslint-plugins/commit/59c6c1f900670e9c015429cb6b54787fc6a06719) Thanks [@Shironex](https://github.com/Shironex)! - Documentation only, no rule behaviour change. The README rules table now marks every rule as either ✅ on in `recommended` or 🔘 opt-in (off or left out of the preset), in a Preset column, so a rule you have to enable yourself no longer shows up as a blank row. Opt-in rule docs say the same in their status line. Package descriptions on npm now list what each plugin actually covers, and the monorepo quick start says plainly that `recommended` enables nothing until you give the rules your workspace scope.

## 0.1.1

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

## 0.1.0

### Minor Changes

- [#19](https://github.com/noctcore/eslint-plugins/pull/19) [`0c26d50`](https://github.com/noctcore/eslint-plugins/commit/0c26d50f109843c9232c79d7349d023b775922c6) Thanks [@Shironex](https://github.com/Shironex)! - New package: rules for code that calls LLM SDKs. First rule, `no-llm-output-to-sink`, in `recommended` at `error`.

  It reports text returned by an awaited OpenAI (`chat.completions.create`, `responses.create`), Anthropic (`messages.create`, including a `tool_use` block's `input`) or Vercel AI SDK (`generateText`, `generateObject` from `ai`) call when it reaches `eval`, `new Function`, a `child_process` shell, Prisma's `$queryRawUnsafe` / `$executeRawUnsafe`, `innerHTML` / `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, the origin of a `fetch` URL or an `fs` path in the same function (OWASP LLM05, Improper Output Handling). It follows `const` bindings and destructuring only, and stays silent once the value goes through a sanitizer, a schema `.parse`, a helper call, a parameter or a `let`, so it needs no configuration. This is a new package, so no existing build changes until you install it and spread `recommended`.
