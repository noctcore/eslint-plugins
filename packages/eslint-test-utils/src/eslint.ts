import { createRequire } from 'node:module';

/**
 * The ESLint `RuleTester` runs on. A static `import` of `eslint` here goes
 * through Vite's resolver, which the `eslint9` resolve hook never sees, so the
 * ESLint 9 run would lint on ESLint 10. `require` from the rule tester's
 * own location resolves through Node, hook included, to the same copy.
 */
export const eslint = ((): typeof import('eslint') => {
  const fromHere = createRequire(import.meta.url);
  return createRequire(fromHere.resolve('@typescript-eslint/rule-tester'))('eslint') as typeof import('eslint');
})();
