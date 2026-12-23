import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import * as parser from '@typescript-eslint/parser';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

/*
 * Each destructured `length` asks how the list it is taken from is used, over all of its
 * references, and how the call that made the list is built. The answer is kept per list for one
 * run of the rule, and the names and strings of the file are counted once. The files are parsed
 * ahead, so the samples time the rule and not the parser.
 */
describe('no-unescaped-html-response: count reads of one name stay linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ languageOptions: { parser }, plugins: { s: { rules: { html: noUnescapedHtmlResponseRule } } }, rules: { 's/html': 'error' } }];
  const parsed = (code: string, reports = 0): SourceCode => {
    expect(linter.verify(code, config as never)).toHaveLength(reports);
    return linter.getSourceCode();
  };
  const run = (sourceCode: SourceCode): void => {
    linter.verify(sourceCode, config as never);
  };
  const repeat = (count: number, line: (index: number) => string): string =>
    Array.from({ length: count }, (_, index) => line(index)).join('\n');

  it('scales near-linearly when many handlers destructure one list', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\nconst rows = await db.all();\n${repeat(count, (index) => `export function h${String(index)}(req, res) { const { length } = rows; res.send(\`<p>\${length}\${rows.length}</p>\`); }`)}`,
      );
    expectLinearScaling(file(100), file(800), run);
  }, 60_000);

  it('scales near-linearly when many handlers each call a function of their own', () => {
    const file = (count: number): SourceCode =>
      parsed(
        repeat(
          count,
          (index) =>
            `export async function h${String(index)}(req, res) { const { length } = await load${String(index)}(); res.send(\`<p>\${length}</p>\`); }`,
        ),
      );
    expectLinearScaling(file(200), file(1600), run);
  }, 60_000);

  it('scales near-linearly when many reported counts come from one object', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\n${repeat(count, (index) => `export async function h${String(index)}(req, res) { const { length } = await db.all(); res.send(\`<p>\${length}</p>\`); }`)}`,
        count,
      );
    expectLinearScaling(file(200), file(1600), run);
  }, 60_000);

  it('scales near-linearly when one count of a call with many arguments is read many times', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\nexport async function h(req, res) { const { length } = await db.all([${repeat(count, (index) => `${String(index)},`)}]); res.send(\`<p>${repeat(count, () => '${length}')}</p>\`); }`,
      );
    expectLinearScaling(file(100), file(800), run);
  }, 60_000);
});
