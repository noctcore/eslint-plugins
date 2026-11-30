import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * `typescript` costs every ESLint process a load of the whole compiler, and
 * only `mutation-entry-must-reach-audit` uses it here. A test in this process
 * cannot tell when it loads: the test runner, the parser and the other test
 * files share one module cache. Each case therefore runs a fresh Node process
 * against the built plugin, once per build format, and reads the module cache
 * before and after the one rule that walks the program.
 */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/audit-graph/', import.meta.url));

const PROBE = `
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [packageRoot, format, fixtures] = process.argv.slice(1);
const fromPackage = createRequire(packageRoot + 'package.json');
const compilerLoaded = () =>
  Object.keys(fromPackage.cache).some((file) => /[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(file));

const loadedModule =
  format === 'cjs'
    ? fromPackage(packageRoot + 'dist/index.cjs')
    : await import(pathToFileURL(packageRoot + 'dist/index.js').href);
const plugin = loadedModule.default ?? loadedModule;
const out = { afterImport: compilerLoaded() };

const { Linter } = fromPackage('eslint');
// A rule of the plugin that reads no types, on the default parser.
out.otherRule = new Linter({ configType: 'flat' })
  .verify('prisma.$queryRawUnsafe(sql);', [{ plugins: { prisma: plugin }, rules: { 'prisma/no-raw-sql-outside-allowlist': 'error' } }], 'service.js')
  .map((message) => message.ruleId);
out.beforeTypedRule = compilerLoaded();

const parser = fromPackage('@typescript-eslint/parser');
const code = [
  "import { Mutation } from './decorators';",
  "import { InvoiceService } from './invoice.service';",
  'export class InvoiceRouter {',
  '  constructor(private readonly invoices: InvoiceService) {}',
  "  @Mutation() async approve() { return this.invoices.approve('1'); }",
  "  @Mutation() async rename() { return this.invoices.rename('1', 'x'); }",
  '}',
].join('\\n');
out.typedRule = new Linter({ configType: 'flat', cwd: fixtures })
  .verify(
    code,
    [
      {
        files: ['**/*.ts'],
        plugins: { prisma: plugin },
        languageOptions: { parser, parserOptions: { projectService: true, tsconfigRootDir: fixtures } },
        rules: { 'prisma/mutation-entry-must-reach-audit': 'error' },
      },
    ],
    fixtures + 'entry.ts',
  )
  .map((message) => message.messageId + '@' + message.line + ': ' + message.message.split(' reaches ')[0]);
out.afterTypedRule = compilerLoaded();
console.log(JSON.stringify(out));
`;

interface ProbeResult {
  readonly afterImport: boolean;
  readonly otherRule: readonly string[];
  readonly beforeTypedRule: boolean;
  readonly typedRule: readonly string[];
  readonly afterTypedRule: boolean;
}

function probe(format: 'esm' | 'cjs'): ProbeResult {
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', PROBE, PACKAGE_ROOT, format, FIXTURES], {
    encoding: 'utf8',
  });
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as ProbeResult;
}

describe('typescript is loaded only for the rule that walks the program', () => {
  it('has a build to probe (run `bun run build` first)', () => {
    expect(existsSync(`${PACKAGE_ROOT}dist/index.js`)).toBe(true);
    expect(existsSync(`${PACKAGE_ROOT}dist/index.cjs`)).toBe(true);
  });

  // Each probe builds the fixture's TypeScript program from cold.
  it.each(['esm', 'cjs'] as const)(
    '%s build: not on import, not for a rule that reads no types, and the typed rule reports as before',
    (format) => {
      const result = probe(format);
      expect(result.afterImport).toBe(false);
      expect(result.otherRule).toEqual(['prisma/no-raw-sql-outside-allowlist']);
      expect(result.beforeTypedRule).toBe(false);
      // `approve` audits and stays silent; `rename` writes with no audit.
      expect(result.typedRule).toEqual(['unauditedMutation@6: `InvoiceRouter.rename`']);
      expect(result.afterTypedRule).toBe(true);
    },
    60_000,
  );
});

describe('loadTypescript', () => {
  afterEach(() => {
    vi.doUnmock('node:module');
    vi.resetModules();
  });

  it('returns the compiler, the same one on every call', async () => {
    const { loadTypescript } = await import('../src/utils/typescript');
    expect(typeof loadTypescript().createSourceFile).toBe('function');
    expect(loadTypescript()).toBe(loadTypescript());
  });

  it('names the rule and the package to install when the peer is missing', async () => {
    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => (request: string) => {
        throw Object.assign(new Error(`Cannot find module '${request}'`), { code: 'MODULE_NOT_FOUND' });
      },
    }));
    const { loadTypescript } = await import('../src/utils/typescript');
    expect(() => loadTypescript()).toThrow(
      /mutation-entry-must-reach-audit.*the `typescript` package could not be loaded\. Install `typescript`/u,
    );
  });
});
