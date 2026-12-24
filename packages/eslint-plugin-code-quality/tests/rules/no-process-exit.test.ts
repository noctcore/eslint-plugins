import { ruleTester, workspacePath } from '@noctcore/eslint-test-utils';

import { noProcessExitRule } from '../../src/rules/no-process-exit';

// Globs are `**/`-prefixed so they match regardless of whether ESLint reports
// the file with an absolute or a project-relative path.
const options = [{ allowIn: ['**/scripts/**', '**/bin/**'] }] as const;

const filename = 'src/lib/player.ts';
const error = { messageId: 'processExit' } as const;

// Exits that stay quiet with no file exemption at all.
const quiet = [
  // Entry files: nothing is exported and the file starts itself.
  '#!/usr/bin/env node\nfunction check() {\n  process.exit(1);\n}',
  'async function main() {\n  if (bad) process.exit(1);\n}\nmain();',
  'function main() {\n  console.log(`${a}exports${b}`);\n  process.exit(1);\n}\nmain();',
  'const main = async () => {\n  await run();\n};\nmain().then(() => process.exit(0));',
  'async function main() {\n  process.exit(1);\n}\nif (!skip) {\n  await main();\n}',
  "const stop = () => {\n  process.exit(0);\n};\nprocess.on('SIGINT', stop);",
  "const fs = require('fs');\nfunction main() {\n  process.exit(1);\n}\nprocess.once('beforeExit', main);",
  '#!/usr/bin/env node\nexport type Options = { port: number };\nexport {};\nfunction check() {\n  process.exit(1);\n}',
  // Exports of types only, in every form.
  ...[
    "export { type A } from './a';",
    'type A = 1;\nexport { type A };',
    "export type * from './a';",
    'export default interface A {}',
    "export type { A } from './a';",
    'export interface A {}',
  ].map((types) => `${types}\nfunction main() {\n  process.exit(1);\n}\nmain();`),
  // Exits that run while any module loads.
  'export const port = 1;\nif (!supported) {\n  process.exit(1);\n}',
  'export const port = 1;\ntry {\n  load();\n} catch (e) {\n  process.exit(1);\n} finally {\n  done();\n}',
  'export const app = 1;\n(async () => {\n  if (bad) process.exit(1);\n})();',
  'export const app = 1;\nvoid (async function () {\n  await load().catch(() => process.exit(1));\n})();',
  'export const app = 1;\nrun().catch((e) => {\n  process.exit(1);\n});',
  "export const app = 1;\nimport('./server.js').catch(() => process.exit(1));",
  "export const app = 1;\nimport('./server.js').then(() => process.exit(0));",
  'module.exports = { app };\nrun()\n  .then(() => process.exit(0))\n  .catch(() => process.exit(1));',
  'exports.app = app;\nif (!process.env.VERCEL) {\n  run().catch(() => process.exit(1));\n}',
];

// Exits in code that somebody else calls.
const reported = [
  'export function stop() {\n  process.exit(1);\n}',
  'export class Database {\n  migrate() {\n    process.exit(1);\n  }\n}',
  'export class Database {\n  state = process.exit(1);\n}',
  'class Database {\n  migrate() {\n    process.exit(1);\n  }\n}\nmodule.exports = Database;',
  'export default function create() {\n  return () => process.exit(1);\n}',
  // A factory of an exported class installs a crash handler.
  "export class Server {\n  static create() {\n    process.on('uncaughtException', () => process.exit(1));\n  }\n}",
  // Nested functions inside a wrapper IIFE, with the result exported.
  'export const kit = (async () => {\n  return () => process.exit(1);\n})();',
  'module.exports = (function () {\n  return function quit() {\n    process.exit(1);\n  };\n})();',
  // A CommonJS module that starts itself is still loaded by others.
  "#!/usr/bin/env node\nfunction main() {\n  process.exit(1);\n}\nmain();\nmodule.exports = main;",
  'function main() {\n  process.exit(1);\n}\nmain();\nexports.main = main;',
  "function main() {\n  process.exit(1);\n}\nmain();\nObject.defineProperty(exports, 'main', { value: main });",
  'function main() {\n  process.exit(1);\n}\nmain();\n(exports as any).main = main;',
  'function main() {\n  process.exit(1);\n}\nmain();\n(module as any).exports = main;',
  "function main() {\n  process.exit(1);\n}\nmain();\nmodule['exports'] = main;",
  'function main() {\n  process.exit(1);\n}\nmain();\nmodule[`exports`] = main;',
  'function main() {\n  process.exit(1);\n}\nmain();\nconst e = exports;\ne.main = main;',
  'function main() {\n  process.exit(1);\n}\nmain();\nObject.assign(module, { exports: main });',
  'function main() {\n  process.exit(1);\n}\nmain();\nexport default main;',
  "export * from './a';\nfunction main() {\n  process.exit(1);\n}\nmain();",
  "export { type A, b } from './a';\nfunction main() {\n  process.exit(1);\n}\nmain();",
  // No sign that the file starts itself.
  'function quit() {\n  process.exit(1);\n}',
  'setup();\nfunction quit() {\n  process.exit(1);\n}',
  // Callbacks that are not the direct continuation of a load-time call.
  'export const a = 1;\nserver.listen(() => process.exit(0));',
  'export const a = 1;\nready.catch(() => process.exit(1));',
  'export const a = 1;\n(() => {\n  process.exit(1);\n})();',
  'export function start() {\n  run().catch(() => process.exit(1));\n}',
  'export const a = 1;\nrun().finally(() => process.exit(0));',
];

ruleTester.run('no-process-exit', noProcessExitRule, {
  valid: [
    ...quiet.map((code) => ({ code, filename })),
    // `cli` files are a default entry point, whatever their directory.
    { code: 'export function main() {\n  process.exit(1);\n}', filename: 'src/cli.ts' },
    { code: 'export function main() {\n  process.exit(1);\n}', filename: 'cli.mjs' },
    // A repo-relative glob matches the absolute filename ESLint passes, read
    // relative to the workspace root (or the working directory).
    {
      code: 'process.exit(1);',
      filename: workspacePath('apps', 'server', 'src', 'env.ts'),
      options: [{ allowIn: ['apps/server/**'] }],
    },
    // Allowlisted CLI/bootstrap files may exit.
    {
      code: 'process.exit(1);',
      filename: 'scripts/bump-version.mjs',
      options,
    },
    {
      code: 'process.exit(0);',
      filename: 'packages/tool/bin/run.ts',
      options,
    },
    // The built-in defaults also cover config files.
    {
      code: 'process.exit(0);',
      filename: 'vitest.config.ts',
    },
    // Not process.exit.
    {
      code: 'queue.exit(0);',
      filename: 'src/lib/queue.ts',
      options,
    },
  ],
  invalid: [
    ...reported.map((code) => ({ code, filename, errors: [error] })),
    {
      code: 'export function main() { process.exit(1); }',
      filename: 'src/client.ts',
      errors: [error],
    },
    // A repo-relative glob matches the absolute filename ESLint passes, read
    // relative to the workspace root (or the working directory).
    {
      code: 'export function stop() { process.exit(1); }',
      filename: workspacePath('apps', 'web', 'src', 'env.ts'),
      options: [{ allowIn: ['apps/server/**'] }],
      errors: [{ messageId: 'processExit' }],
    },
    {
      code: 'export function stop() { process.exit(1); }',
      filename: 'src/lib/player.ts',
      options,
      errors: [{ messageId: 'processExit' }],
    },
    // Computed callee must not bypass the rule.
    {
      code: "export function stop() { process['exit'](0); }",
      filename: 'src/lib/player.ts',
      options,
      errors: [{ messageId: 'processExit' }],
    },
  ],
});
