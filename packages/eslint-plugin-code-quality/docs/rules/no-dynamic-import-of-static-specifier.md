# `noctcore-code-quality/no-dynamic-import-of-static-specifier`

> A file that imports a module statically must not also `import()` it: the dynamic import splits nothing.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A bundler cannot put a module in its own chunk when the same file already loads it with a static
`import`. The static import pulls the module into the importing chunk, so the `import()` resolves
from memory, saves no bytes and delays nothing. A comment such as "lazy-loaded to keep the first
paint small" is then wrong, and the cost it claimed to avoid is paid on every load.

```ts bad
import { motion } from 'animation-lib';

export const loadMotion = () => import('animation-lib');
```

```ts good
export const loadMotion = () => import('animation-lib');
```

## What it flags

An `import('x')` call, reported on the call, when the same file also has a static load of the
exact same string `x`: `import ... from 'x'`, a side-effect `import 'x'`, `export { a } from 'x'`
or `export * from 'x'`. Order does not matter, and every dynamic import of `x` is reported. A
template literal without expressions (`` import(`x`) ``) is a literal specifier.

```ts bad reports=2
export * from 'lib';

const first = () => import('lib');
const second = () => import('lib');
```

```ts good
const first = () => import('lib');
const second = () => import('lib');
```

## What it does not flag

- A specifier that is only imported dynamically: that is the real split point.
- Type-only statics, which the compiler erases: `import type`, `export type { A } from 'x'`,
  `export type * from 'x'`, and an import or re-export whose specifiers are all inline `type`
  specifiers (`import { type A } from 'x'`). Under `verbatimModuleSyntax` the last form leaves a bare
  side-effect import behind, which the rule still treats as erased.
- A computed specifier (`import(name)`, `` import(`x/${name}`) ``): nothing to compare.
- A different string: `import('x/sub')` next to `import ... from 'x'`.
- A local re-export without a source (`export { a }`).
- **Cross-file cases.** The rule is file-local. A module that another file imports statically
  while this file imports it dynamically cannot be seen from here, and is not reported.

```ts good
import type { Motion } from 'animation-lib';

export const loadMotion = (): Promise<{ motion: Motion }> => import('animation-lib');
```

## When not to use it

In code that is never bundled or split (a Node service, a script), where `import()` is used for its
timing or its error handling rather than for a chunk.

## Related

- [`no-double-assertion`](./no-double-assertion.md) and the other opt-in house policies in this
  package follow the same pattern: a precise syntactic check that a project adopts on purpose.
