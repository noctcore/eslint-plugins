import { describe, expect, test } from 'bun:test';

import { createTestsWriteOnlyUnderTmpdirRule } from '../../src/typescript';
import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';

import { createFakeCtx } from '../test-utils/createFakeCtx';
import { createFixture, runSync } from '../test-utils/diskFixture';

const run = (files: Record<string, string>, options = {}) =>
  runSync(createTestsWriteOnlyUnderTmpdirRule(options), createFixture(files).context());

const IMPORTS = "import { writeFileSync, rmSync, mkdirSync, mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\n";

describe('tests-write-only-under-tmpdir', () => {
  test('reports a write rooted at process.cwd(), the issue shape', () => {
    const violations = run({
      'src/gen.test.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'generated.ts'), out);\n`,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ rule: 'tests-write-only-under-tmpdir', file: 'src/gen.test.ts', line: 4 });
    expect(violations[0]?.message).toContain('`writeFileSync`');
    expect(violations[0]?.message).toContain('process.cwd()');
  });

  test('passes a path through mkdtempSync(join(tmpdir(), ...)), the issue good shape', () => {
    expect(
      run({
        'src/gen.test.ts': `${IMPORTS}writeFileSync(join(mkdtempSync(join(tmpdir(), 'x-')), 'generated.ts'), out);\n`,
      }),
    ).toEqual([]);
  });

  test('reports import.meta.dirname, __dirname, import.meta.url and a configured repo-root helper', () => {
    const violations = run(
      {
        'a.test.ts': `${IMPORTS}rmSync(join(import.meta.dirname, 'out'), { recursive: true });`,
        'b.test.ts': `${IMPORTS}mkdirSync(path.resolve(__dirname, '..', 'tmp'));`,
        'c.test.ts': `${IMPORTS}writeFileSync(fileURLToPath(new URL('./x.json', import.meta.url)), '{}');`,
        'd.test.ts': `${IMPORTS}writeFileSync(join(repoRoot(), 'x'), '');`,
      },
      { repoRootHelpers: ['repoRoot'] },
    );
    expect(violations.map((v) => v.file)).toEqual(['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts']);
  });

  test('follows a const to its root, both ways', () => {
    const violations = run({
      'a.test.ts': `${IMPORTS}const root = process.cwd();\nconst out = join(root, 'out.txt');\nwriteFileSync(out, '');\n`,
      'b.test.ts': `${IMPORTS}const dir = mkdtempSync(join(tmpdir(), 'x-'));\nconst out = join(dir, 'out.txt');\nwriteFileSync(out, '');\n`,
    });
    expect(violations.map((v) => v.file)).toEqual(['a.test.ts']);
  });

  test('covers the fs/promises forms and a namespace import', () => {
    const violations = run({
      'a.test.ts': "import { writeFile, rm } from 'node:fs/promises';\nawait writeFile(`${process.cwd()}/a.txt`, '');\nawait rm(process.cwd() + '/b');\n",
      'b.test.ts': "import fs from 'node:fs';\nfs.writeFileSync(join(process.cwd(), 'c'), '');\n",
      'c.test.ts': "import * as fsp from 'node:fs/promises';\nawait fsp.mkdir(join(process.cwd(), 'd'));\n",
      'd.test.ts': "import { promises } from 'node:fs';\nawait promises.rm(join(process.cwd(), 'e'));\n",
    });
    expect(violations).toHaveLength(5);
  });

  test('checks only the destination of a copy, and both ends of a rename', () => {
    const violations = run({
      'a.test.ts': `${IMPORTS}import { cpSync, renameSync } from 'node:fs';\ncpSync(join(process.cwd(), 'fixtures'), mkdtempSync(join(tmpdir(), 'f-')), { recursive: true });\ncpSync('a', join(process.cwd(), 'b'));\nrenameSync(join(tmpdir(), 'a'), join(process.cwd(), 'b'));\n`,
    });
    expect(violations.map((v) => v.line)).toEqual([6, 7]);
  });

  test('leaves what it cannot resolve alone', () => {
    expect(
      run({
        'a.test.ts': `${IMPORTS}let dir;\nbeforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'x-')); });\nwriteFileSync(join(dir, 'a'), '');\nwriteFileSync(somewhere, '');\nwriteFileSync(join(fixture.path, 'x'), '');\nwriteFileSync('relative.txt', '');\nwriteFileSync(opts.target, '');\n`,
        'b.test.ts': "import { writeFileSync } from './helpers';\nwriteFileSync(join(process.cwd(), 'x'), '');\n",
        'c.test.ts': "function writeFileSync(a, b) {}\nwriteFileSync(join(process.cwd(), 'x'), '');\n",
        'd.test.ts': "import { writeFileSync } from 'node:fs';\nwriteFileSync(join(process.cwd(), 'x'), '');\nconst note = \"writeFileSync(join(process.cwd(), 'y'))\";\n",
      }),
    ).toHaveLength(1);
  });

  test('reads only test files by default, and honours testGlobs', () => {
    const files = { 'src/tool.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'a'), '');`, 'e2e/x.spec.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'a'), '');` };
    expect(run(files).map((v) => v.file)).toEqual(['e2e/x.spec.ts']);
    expect(run(files, { testGlobs: ['src/**/*.ts'] }).map((v) => v.file)).toEqual(['src/tool.ts']);
  });

  test('writeFunctions names the calls, helperWriteFunctions adds project helpers', () => {
    const files = { 'a.test.ts': `${IMPORTS}writeFixture(join(process.cwd(), 'a'), '');\nwriteFileSync(join(process.cwd(), 'b'), '');` };
    expect(run(files)).toHaveLength(1);
    expect(run(files, { helperWriteFunctions: ['writeFixture'] })).toHaveLength(2);
    expect(run(files, { writeFunctions: ['rmSync'] })).toHaveLength(0);
  });

  test('allowedFiles and allowedPaths exempt a deliberate write', () => {
    const files = {
      'a.test.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'a'), '');`,
      'b.test.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'snapshots', 'b'), '');`,
    };
    expect(run(files, { allowedFiles: ['a.test.ts'] }).map((v) => v.file)).toEqual(['b.test.ts']);
    expect(run(files, { allowedPaths: ['snapshots'] }).map((v) => v.file)).toEqual(['a.test.ts']);
  });

  test('resolves a name through the scope that is visible where it is used', () => {
    const violations = run({
      'a.test.ts': `${IMPORTS}it('a', () => {\n  const dir = mkdtempSync(join(tmpdir(), 'x-'));\n  writeFileSync(join(dir, 'f'), '');\n});\nit('b', () => {\n  const dir = process.cwd();\n  writeFileSync(join(dir, 'f'), '');\n});\n`,
    });
    expect(violations.map((v) => v.line)).toEqual([10]);
  });

  test('a parameter that shadows a repo-rooted const is not followed', () => {
    expect(
      run({ 'a.test.ts': `${IMPORTS}const dir = process.cwd();\nfunction write(dir) { writeFileSync(join(dir, 'f'), ''); }\n` }),
    ).toEqual([]);
  });

  test('a mkdtemp under the working tree is not a temp root', () => {
    const violations = run({
      'a.test.ts': `${IMPORTS}const dir = mkdtempSync(join(process.cwd(), '.tmp-'));\nwriteFileSync(join(dir, 'f'), '');\n`,
    });
    expect(violations).toHaveLength(1);
    expect(run({ 'b.test.ts': `${IMPORTS}const dir = mkdtempSync('x-');\nwriteFileSync(join(dir, 'f'), '');\n` })).toEqual([]);
  });

  test('reads cwd() imported from process as a root', () => {
    const violations = run({
      'a.test.ts': `${IMPORTS}import { cwd } from 'node:process';\nwriteFileSync(join(cwd(), 'f'), '');\n`,
      'b.test.ts': `${IMPORTS}import proc from 'process';\nwriteFileSync(join(proc.cwd(), 'f'), '');\n`,
    });
    expect(violations).toHaveLength(2);
  });

  test('skips process.cwd() once the file calls chdir, but not __dirname', () => {
    const files = {
      'a.test.ts': `${IMPORTS}process.chdir(dir);\nwriteFileSync(join(process.cwd(), 'f'), '');\nwriteFileSync(join(__dirname, 'g'), '');\n`,
    };
    expect(run(files).map((v) => v.line)).toEqual([6]);
  });

  test('an unrelated local with an fs name is not read as an fs call', () => {
    expect(
      run({
        'a.test.ts': "import { writeFileSync } from 'node:fs';\nfunction go(writeFileSync) {\n  writeFileSync(join(process.cwd(), 'x'), '');\n}\n",
        'b.test.ts': "import fs from 'node:fs';\nfunction go() {\n  const fs = makeFs();\n  fs.writeFileSync(join(process.cwd(), 'x'), '');\n}\n",
        'c.test.ts': "import { rmSync } from 'node:fs';\nit('x', () => {\n  const rmSync = vi.fn();\n  rmSync(join(process.cwd(), 'x'));\n});\n",
      }),
    ).toEqual([]);
    expect(
      run({
        'd.test.ts': "import { rmSync } from 'node:fs';\nit('x', () => {\n  rmSync(join(process.cwd(), 'x'));\n});\n",
        'e.test.ts': "function go() {\n  if (a) { var fs = require('node:fs'); }\n  fs.rmSync(join(process.cwd(), 'x'));\n}\n",
      }),
    ).toHaveLength(2);
  });

  test('reads a large file in linear time (chained consts reused across many tests)', () => {
    const build = (count: number): Record<string, string> => {
      let body = IMPORTS;
      for (let i = 0; i < count; i += 1) {
        body += `it('case ${String(i)}', () => {\n  const dir = mkdtempSync(join(tmpdir(), 'x-'));\n  const file = join(dir, 'a');\n  const out = join(file, 'b.ts');\n  writeFileSync(out, '');\n});\n`;
      }
      return { 'a.test.ts': body };
    };
    // The in-memory ctx globs without braces, so name the test files plainly; a bad write proves the file is read.
    const rule = createTestsWriteOnlyUnderTmpdirRule({ testGlobs: ['**/*.test.ts'] });
    const probe = { 'a.test.ts': `${IMPORTS}writeFileSync(join(process.cwd(), 'x'), '');` };
    expect(rule.run?.(createFakeCtx({ files: probe }))).toHaveLength(1);
    // 8x the input: a linear scan stays near 8x the CPU time, a quadratic or worse one is far past the limit.
    expectLinearScaling(build(8), build(64), (files) => {
      expect(rule.run?.(createFakeCtx({ files }))).toEqual([]);
    });
  }, 60_000);
});
