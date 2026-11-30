import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/*
 * `typescript` costs every ESLint process a load of the whole compiler, so the
 * plugin may only pay it when `typed-event-names` parses the event names
 * module. A test in this process cannot tell: the test runner, the parser and
 * the other test files share one module cache. Each case therefore runs a
 * fresh Node process against the built plugin, once per build format, and
 * reads the module cache at three points.
 */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TUPLE = fileURLToPath(new URL('./fixtures/events/tuple.ts', import.meta.url));

const PROBE = `
import { createRequire } from 'node:module';
import Module from 'node:module';
import { pathToFileURL } from 'node:url';

const [packageRoot, format, catalog, peer] = process.argv.slice(1);
const fromPackage = createRequire(packageRoot + 'package.json');
if (peer === 'missing') {
  const resolveFilename = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === 'typescript') {
      throw Object.assign(new Error("Cannot find module 'typescript'"), { code: 'MODULE_NOT_FOUND' });
    }
    return resolveFilename.call(this, request, ...rest);
  };
}
const compilerLoaded = () =>
  Object.keys(fromPackage.cache).some((file) => /[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(file));

const loadedModule =
  format === 'cjs'
    ? fromPackage(packageRoot + 'dist/index.cjs')
    : await import(pathToFileURL(packageRoot + 'dist/index.js').href);
const plugin = loadedModule.default ?? loadedModule;
const out = { afterImport: compilerLoaded() };

const { Linter } = fromPackage('eslint');
const linter = new Linter({ configType: 'flat' });
const lint = (code, rules) =>
  linter.verify(code, [{ plugins: { observability: plugin }, rules }], 'service.js').map((message) => message.messageId);

// Another rule of the plugin, and the parsing rule on a file with no event field.
out.otherRule = lint("log.info('paid');", { 'observability/require-event-field': 'error' });
out.noEventField = lint("log.info({ id: 1 }, 'paid');", {
  'observability/typed-event-names': ['error', { eventNamesModule: catalog }],
});
out.beforeParse = compilerLoaded();

try {
  out.parsed = lint("log.info({ event: 'invoice.paid' }); log.info({ event: 'invoice.payed' });", {
    'observability/typed-event-names': ['error', { eventNamesModule: catalog }],
  });
} catch (error) {
  out.error = String(error.message);
}
out.afterParse = compilerLoaded();
console.log(JSON.stringify(out));
`;

interface ProbeResult {
  readonly afterImport: boolean;
  readonly otherRule: readonly string[];
  readonly noEventField: readonly string[];
  readonly beforeParse: boolean;
  readonly parsed?: readonly string[];
  readonly error?: string;
  readonly afterParse: boolean;
}

function probe(format: 'esm' | 'cjs', peer: 'installed' | 'missing'): ProbeResult {
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', PROBE, PACKAGE_ROOT, format, TUPLE, peer],
    { encoding: 'utf8' },
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as ProbeResult;
}

// Each case starts a Node process, which takes seconds while the whole workspace suite runs in parallel.
const PROBE_TIMEOUT_MS = 60_000;

describe('typescript is loaded only when typed-event-names parses a module', () => {
  it('has a build to probe (run `bun run build` first)', () => {
    expect(existsSync(`${PACKAGE_ROOT}dist/index.js`)).toBe(true);
    expect(existsSync(`${PACKAGE_ROOT}dist/index.cjs`)).toBe(true);
  });

  it.each(['esm', 'cjs'] as const)(
    '%s build: not on import, not for other rules, on the first parse',
    (format) => {
      const result = probe(format, 'installed');
      expect(result.afterImport).toBe(false);
      expect(result.otherRule).toEqual(['missingPayload']);
      expect(result.noEventField).toEqual([]);
      expect(result.beforeParse).toBe(false);
      // The rule reports as it did when the compiler was imported up front.
      expect(result.error).toBeUndefined();
      expect(result.parsed).toEqual(['unknownEvent']);
      expect(result.afterParse).toBe(true);
    },
    PROBE_TIMEOUT_MS,
  );

  it.each(['esm', 'cjs'] as const)(
    '%s build: without the peer the plugin loads, other rules run, and the parsing rule says what to install',
    (format) => {
      const result = probe(format, 'missing');
      expect(result.afterImport).toBe(false);
      expect(result.otherRule).toEqual(['missingPayload']);
      expect(result.noEventField).toEqual([]);
      expect(result.parsed).toBeUndefined();
      expect(result.error).toContain('the `typescript` package could not be loaded');
      expect(result.error).toContain('Install `typescript`');
      expect(result.error).toContain('typed-event-names');
      expect(result.afterParse).toBe(false);
    },
    PROBE_TIMEOUT_MS,
  );
});
