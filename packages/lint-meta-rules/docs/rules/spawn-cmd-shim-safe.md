# `spawn-cmd-shim-safe`

> No JS or TS file spawns a package manager or a `node_modules/.bin` CLI by name, because on Windows each is a `.cmd` shim that Node cannot start without a shell.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createSpawnCmdShimSafeRule` from `@noctcore/lint-meta-rules/typescript` · Category `source-text` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

`pnpm`, `npx`, `npm`, `tsx` and `turbo` are shell scripts on macOS and Linux and a `.cmd` file beside
them on Windows. libuv only searches PATH for `.com` and `.exe`, and Node refuses to start a `.cmd`
without a shell, so `spawn('pnpm', ['install'])` works on every machine but a Windows one, where it
fails with `ENOENT` or `EINVAL`. A dev launcher or a build script that does this breaks for one half of
a team and looks fine in Linux CI.

## What it flags

A call to `spawn`, `spawnSync`, `execFile` or `execFileSync` from `child_process` or `node:child_process` (a named import, even renamed, a namespace or default import, `require`, or a destructured `require`) whose program is:

- a string that names a configured command (`'pnpm'`), or a path through `node_modules/.bin`;
- a `const` in the same file holding one, or a path built with a `'.bin'` segment
  (`join(root, 'node_modules', '.bin', 'tsc')`);
- a parameter of a local function that hands it straight to the spawn, reported at each call of that
  function that passes a shim.

```ts
// scripts/dev.mjs: reported
spawn('pnpm', ['--filter', '@repo/web', 'dev'], { stdio: 'inherit' });
```

## What it does not flag

- A program that comes from a configured helper (`helpers: ['spawnPlan']`), `process.execPath` with a
  JS entry, or a real executable such as `git` or `node`.
- A spawn with an explicit `shell` option (anything but a literal `false`, written inline or as a same-scope `const` options object) when the program is a string and there is no argument list or every argument is a string literal: cmd.exe finds the `.cmd`, and constant arguments are safe to re-parse. A dynamic argument under a shell is reported, and so is a wrapper that passes the shell itself when a call hands it dynamic arguments.
- `spawn` from cross-spawn, nano-spawn, execa or a pty library, and any other `obj.spawn`: they are different APIs that find the `.cmd` themselves.
- A program chosen by a condition (`win32 ? 'cmd.exe' : 'pnpm'`), whose POSIX branch is correct, and
  a value that arrives from another module or a property (`plan.command`).
- The same text in a string, a comment or a doc: the file is read through the TypeScript parser.
- Generated files (`*.gen.ts`, `generated/`, `@generated/`), `build` and `out` folders and `*.min.js`.

## Options

```ts
import { createSpawnCmdShimSafeRule } from '@noctcore/lint-meta-rules/typescript';

createSpawnCmdShimSafeRule(options?: SpawnCmdShimSafeOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `commands` | `string[]` | `pnpm`, `pnpx`, `npx`, `npm`, `yarn`, `corepack`, `tsx`, `turbo` | Command names that are shims on Windows. A `node_modules/.bin` path is always one. |
| `installedBins` | `boolean` | `true` | Also treat every name in the root's, `apps/*` and `packages/*` `node_modules/.bin` as a shim. Adds nothing when nothing is installed. |
| `helpers` | `string[]` | `[]` | Names of helpers that make a spawn portable (for example `spawnPlan`); a program from one is never reported, and the first is named in the message. |
| `sourceGlobs` | `string[]` | `['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']` | Source files to read. `node_modules`, `dist` and similar are always skipped. |
| `allowedFiles` | `string[]` | `[]` | Globs of files that may spawn a shim (a script that only ever runs on Linux). |
| `generatedFiles` | `string[]` | `['**/*.gen.{ts,tsx}', '**/generated/**', '**/@generated/**']` | Globs of generated files, which are skipped. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createSpawnCmdShimSafeRule({
  helpers: ['spawnPlan'],
  allowedFiles: ['tools/migrate-image/**'],
});
```

Needs the optional peer `typescript`.

## When not to use it

If the repo only ever runs its scripts on Linux and macOS, there is nothing to break.
