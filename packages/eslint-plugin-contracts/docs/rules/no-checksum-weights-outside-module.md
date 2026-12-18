# `noctcore-contracts/no-checksum-weights-outside-module`

> Keep an identifier checksum weight vector in the one module that validates it.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

The weights of an identifier checksum (a national ID number, a tax number) are a fixed, distinctive
sequence. When a second copy appears in a form, a seed script or a second validator, the two drift: one gets
a fix, the other keeps accepting bad numbers. The sequences are distinctive enough that an exact match is
almost never a coincidence.

## What it flags

An array literal whose elements are numeric literals equal, in order, to a configured weight vector, in a
file outside `allowIn`. The defaults are the public weights of the Polish PESEL (`1, 3, 7, 9, 1, 3, 7, 9, 1, 3`),
NIP (`6, 5, 7, 2, 3, 4, 5, 6, 7`) and REGON (`8, 9, 2, 3, 4, 5, 6, 7`) numbers.

```ts bad reports=2
const weights = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
const sum = digits.reduce((acc, digit, index) => acc + digit * [8, 9, 2, 3, 4, 5, 6, 7][index], 0);
```

```ts good
import { isValidPesel } from '@/shared/validators';

const ok = isValidPesel(value);
```

## What it does not flag

Arrays that differ in length, order or any value; arrays with a spread, a hole or a non-literal element
(`[...head, 3, 7]`, `[1, 3, x]`); numbers in strings; and anything in a test or spec file by default.

```ts good
const rotated = [3, 7, 9, 1, 3, 7, 9, 1, 3, 1];
const computed = [1, 3, 7, 9, 1, 3, 7, 9, 1, base];
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `vectors` | `{ name: string, weights: number[] }[]` | PESEL, NIP and REGON | The vectors to report. Passing it replaces the default list. |
| `allowIn` | `string[]` (globs) | `['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']` | Files that may hold the vectors: the one validators module, and tests. Passing it replaces the default list. |

Globs are matched against the file's absolute path and its path relative to the working directory and to
the workspace root, so `packages/shared/**` and `**/shared/**` both work.

```js
'noctcore-contracts/no-checksum-weights-outside-module': ['error', {
  vectors: [{ name: 'PESEL', weights: [1, 3, 7, 9, 1, 3, 7, 9, 1, 3] }],
  allowIn: ['**/shared/src/constants/validators.ts', '**/*.test.ts'],
}]
```

```ts bad options={"vectors":[{"name":"Account check","weights":[7,3,9]}],"allowIn":["**/constants/validators.ts"]} filename=src/forms/account.ts reports=1
const weights = [7, 3, 9];
```

```ts good options={"vectors":[{"name":"Account check","weights":[7,3,9]}],"allowIn":["**/constants/validators.ts"]} filename=src/constants/validators.ts relocation
export const WEIGHTS = [7, 3, 9];
```

**In `recommended`:** no. It is opt-in: the defaults are the Polish identifier numbers, so a project with
other checksums lists its own `vectors` first.

## When not to use it

If you validate no identifier checksums, or you keep several validators on purpose, leave it off. Widen
`allowIn` to list every module that is allowed to hold a vector.
