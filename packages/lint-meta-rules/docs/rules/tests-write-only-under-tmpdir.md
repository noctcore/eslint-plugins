# `tests-write-only-under-tmpdir`

> A test writes, removes and creates files only under the temp directory, never at a path rooted in the working tree.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createTestsWriteOnlyUnderTmpdirRule` from `@noctcore/lint-meta-rules/typescript` · Category `testing` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

A test that writes into the tree can leave state behind for the next run, and a test that regenerates a
file in the live tree can pass only because the tree was already right: the generator wrote the same
bytes over themselves. Pointing the same test at a directory from `mkdtempSync(join(tmpdir(), '...'))`
makes it prove that the generator produces the file, and leaves nothing to clean up.

## What it flags

A call to an `fs` or `fs/promises` function that changes the disk (`writeFile`, `appendFile`, `mkdir`,
`rm`, `rmdir`, `unlink`, `copyFile`, `cp`, `rename`, each with its `Sync` form), in a test file, whose path
visibly starts at one of:

- `process.cwd()` (also `cwd()` imported from `process` or `node:process`);
- `import.meta.dirname`, `import.meta.dir`, `import.meta.filename` or `import.meta.url`, including
  `fileURLToPath(new URL('./x', import.meta.url))`;
- `__dirname` or `__filename`;
- a function named in `repoRootHelpers`.

The path can be passed through `join`, `resolve`, `normalize`, `dirname`, a template literal, `+`, or a
`const` visible where the name is used (an inner `const` or a parameter shadows an outer one). For `copyFile` and `cp` only the destination counts (copying out of the tree is
how a fixture is built); for `rename` both ends do.

```ts
// src/generate.test.ts: reported
writeFileSync(join(process.cwd(), 'generated.ts'), out);
```

```ts
// src/generate.test.ts: passes
const dir = mkdtempSync(join(tmpdir(), 'gen-'));
writeFileSync(join(dir, 'generated.ts'), out);
```

## What it does not flag

- A path from `os.tmpdir()`, a `mkdtemp` made under it, or `TMPDIR`. A `mkdtemp` made under `process.cwd()` is inside the tree and is reported.
- `process.cwd()` in a file that calls `chdir`, since what it names changes at run time (`__dirname` and `import.meta` paths are still read).
- A path the rule cannot resolve: a parameter, a `let`, a property (`fixture.path`), a call it does not
  know, or a relative literal. A missed write costs less than a wrong report.
- A function that merely shares a name with an `fs` function: the name must be imported from `fs`,
  `node:fs`, `fs/promises`, `node:fs/promises` or `fs-extra` (or be a member of such an import).
- A source file that is not a test file.

## Options

```ts
import { createTestsWriteOnlyUnderTmpdirRule } from '@noctcore/lint-meta-rules/typescript';

createTestsWriteOnlyUnderTmpdirRule(options?: TestsWriteOnlyUnderTmpdirOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `testGlobs` | `string[]` | `['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']` | Test files to read. `node_modules`, `dist` and similar are always skipped. |
| `writeFunctions` | `string[]` | the `fs` functions above | `fs` functions that change the disk, matched on an `fs` import. |
| `helperWriteFunctions` | `string[]` | `[]` | Project helpers that write their first argument (`writeFixture`), matched by name wherever they come from. |
| `repoRootHelpers` | `string[]` | `[]` | Functions whose result is the repo root or a folder in it (`repoRoot`). |
| `allowedFiles` | `string[]` | `[]` | Globs of test files that write into the tree on purpose. |
| `allowedPaths` | `string[]` | `[]` | Regular expressions tested against the source text of the path argument, for a deliberate fixture copy. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createTestsWriteOnlyUnderTmpdirRule({
  repoRootHelpers: ['repoRoot'],
  helperWriteFunctions: ['writeFixture'],
  allowedPaths: ['\\bfixtures[\\\\/]scratch\\b'],
});
```

Needs the optional peer `typescript`.

## When not to use it

A repo whose tests deliberately exercise a generator against the live tree has a different problem; use
`allowedFiles` for those few files rather than turning the rule off. Medium false-positive risk: a fixture
copy built from the repo is the usual reason to set `allowedPaths`.
