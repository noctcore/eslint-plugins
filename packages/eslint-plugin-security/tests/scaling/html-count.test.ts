import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import * as parser from '@typescript-eslint/parser';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

/*
 * Each destructured `length` asks how the list it is taken from and the object that list was
 * loaded by are used, over all of their references. The answers are kept per name for one run of
 * the rule, so many reads of one name cost one walk. The files are parsed ahead, so the samples
 * time the rule and not the parser.
 */
describe('no-unescaped-html-response: count reads of one name stay linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ languageOptions: { parser }, plugins: { s: { rules: { html: noUnescapedHtmlResponseRule } } }, rules: { 's/html': 'error' } }];
  const parsed = (code: string): SourceCode => {
    expect(linter.verify(code, config as never)).toHaveLength(0);
    return linter.getSourceCode();
  };
  const run = (sourceCode: SourceCode): void => {
    expect(linter.verify(sourceCode, config as never)).toHaveLength(0);
  };
  const repeat = (count: number, line: (index: number) => string): string =>
    Array.from({ length: count }, (_, index) => line(index)).join('\n');

  it('scales near-linearly when many handlers destructure one list', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\nconst rows = await db.all();\n${repeat(count, (index) => `export function h${String(index)}(req, res) { const { length } = rows; res.send(\`<p>\${length}\${rows.length}</p>\`); }`)}`,
      );
    expectLinearScaling(file(400), file(3200), run);
  }, 60_000);

  it('scales near-linearly when many lists are loaded by one object', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\n${repeat(count, (index) => `export async function h${String(index)}(req, res) { const { length } = await db.all(); res.send(\`<p>\${length}</p>\`); }`)}`,
      );
    expectLinearScaling(file(400), file(3200), run);
  }, 60_000);

  it('scales near-linearly when one count of a call with many arguments is read many times', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import db from './db';\nexport async function h(req, res) { const { length } = await db.all([${repeat(count, (index) => `${String(index)},`)}]); res.send(\`<p>${repeat(count, () => '${length}')}</p>\`); }`,
      );
    expectLinearScaling(file(400), file(3200), run);
  }, 60_000);

  it('scales near-linearly when many methods of a class call one injected service', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import { Search } from './search';\nexport class C {\n${repeat(count, (index) => `async m${String(index)}(req, res) { const { length } = await this.search.all(); res.send(\`<p>\${length}</p>\`); }`)}\nconstructor(private readonly search: Search) {} }`,
      );
    expectLinearScaling(file(400), file(3200), run);
  }, 60_000);

  it('scales near-linearly when one request field is given many times to a lookup', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `import { Search } from './search';\nexport class C { constructor(private readonly search: Search) {} async page(@Query('q') q, @Res() res) { const { length } = await this.search.find([${repeat(count, () => 'q,')}]); res.send(\`<p>\${length}</p>\`); } }`,
      );
    expectLinearScaling(file(2000), file(16_000), run);
  }, 60_000);
});
