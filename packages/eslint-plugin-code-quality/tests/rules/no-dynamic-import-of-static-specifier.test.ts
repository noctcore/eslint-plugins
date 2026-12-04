import { ruleTester } from '@noctcore/eslint-test-utils';

import { noDynamicImportOfStaticSpecifierRule } from '../../src/rules/no-dynamic-import-of-static-specifier';

ruleTester.run('no-dynamic-import-of-static-specifier', noDynamicImportOfStaticSpecifierRule, {
  valid: [
    // A dynamic import of a specifier nothing imports statically is a real split point.
    { code: "async function load() { return import('chart-lib'); }" },
    // Different specifiers.
    { code: "import { a } from 'one'; const load = () => import('two');" },
    // A type-only static import is erased, so the dynamic import is the only load.
    { code: "import type { Motion } from 'animation-lib'; const load = () => import('animation-lib');" },
    { code: "export type { Motion } from 'animation-lib'; const load = () => import('animation-lib');" },
    { code: "import { type Motion } from 'animation-lib'; const load = () => import('animation-lib');" },
    { code: "export { type Motion } from 'animation-lib'; const load = () => import('animation-lib');" },
    { code: "export type * from 'animation-lib'; const load = () => import('animation-lib');" },
    // A computed specifier cannot be compared.
    { code: "import { a } from 'one'; const load = (name: string) => import(name);" },
    { code: "import { a } from 'one'; const load = (n: string) => import(`one/${n}`);" },
    // Only a static import of the exact same string counts.
    { code: "import { a } from 'one'; const load = () => import('one/sub');" },
    // A local re-export without a source does not load a module.
    { code: "const a = 1; export { a }; const load = () => import('one');" },
    // A second dynamic import of the same specifier with no static one is fine.
    { code: "const a = () => import('one'); const b = () => import('one');" },
  ],
  invalid: [
    {
      code: "import { motion } from 'animation-lib';\nconst load = () => import('animation-lib');",
      errors: [{ messageId: 'dynamicOfStatic', data: { specifier: 'animation-lib' }, line: 2 }],
    },
    // Side-effect and default imports count.
    {
      code: "import 'polyfill';\nconst load = () => import('polyfill');",
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    {
      code: "import lib from 'lib';\nconst load = () => import('lib');",
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    // A re-export from the specifier is a static load too.
    {
      code: "export { a } from 'lib';\nconst load = () => import('lib');",
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    {
      code: "export * from 'lib';\nconst load = () => import('lib');",
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    // Order does not matter: the dynamic import may come first.
    {
      code: "const load = () => import('lib');\nimport { a } from 'lib';",
      errors: [{ messageId: 'dynamicOfStatic', line: 1 }],
    },
    // A mixed import with a value specifier is a real load.
    {
      code: "import { type A, b } from 'lib';\nconst load = () => import('lib');",
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    // A template literal without expressions is a literal specifier.
    {
      code: 'import { a } from \'lib\';\nconst load = () => import(`lib`);',
      errors: [{ messageId: 'dynamicOfStatic' }],
    },
    // Each dynamic import is reported.
    {
      code: "import { a } from 'lib';\nconst x = () => import('lib');\nconst y = () => import('lib');",
      errors: [{ messageId: 'dynamicOfStatic' }, { messageId: 'dynamicOfStatic' }],
    },
  ],
});
