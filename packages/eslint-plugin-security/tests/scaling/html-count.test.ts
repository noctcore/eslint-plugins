import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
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
  const config = [{ plugins: { s: { rules: { html: noUnescapedHtmlResponseRule } } }, rules: { 's/html': 'error' } }];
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
});
