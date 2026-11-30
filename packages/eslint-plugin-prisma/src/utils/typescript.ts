import { createRequire } from 'node:module';

import type ts from 'typescript';

type TypeScript = typeof ts;

let loaded: TypeScript | undefined;

/**
 * The `typescript` module, loaded on the first call and kept.
 *
 * Importing it at the top of a rule file makes every consumer pay for the
 * compiler when the plugin loads, whether or not a rule that parses with it
 * is switched on. A rule calls this where it parses instead, so a config
 * without such a rule never loads the compiler.
 *
 * `createRequire` is the one loader that is synchronous in both builds: the
 * ESM build has no `require`, and a rule cannot await an `import()`.
 */
export function loadTypescript(): TypeScript {
  if (loaded === undefined) {
    try {
      loaded = createRequire(import.meta.url)('typescript') as TypeScript;
    } catch (error) {
      throw new Error(
        '@noctcore/eslint-plugin-prisma: `mutation-entry-must-reach-audit` walks the call graph with the TypeScript compiler API, and the `typescript` package could not be loaded. Install `typescript` (a peer dependency, >=5.0.0 <7) next to the plugin.',
        { cause: error },
      );
    }
  }
  return loaded;
}
