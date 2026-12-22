import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

/*
 * A `.length` read asks what the object may be, over the bindings, calls and callers of the file.
 * Three shapes repeat that work: many reads of one parameter with many callers (every read visits
 * every caller unless the answer is kept per binding), a chain of bindings each read twice
 * (`const b = a || a`, exponential unless a binding is followed once), and many reads of one binding
 * with many writes. Each sample lints a file that is already parsed, so it times the rule and not
 * the parser. The reads sit in one template, because the rule's own cost for many separate response
 * calls in one function is not linear.
 */
describe('no-unescaped-html-response: a count stays linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: { s: { rules: { 'no-unescaped-html-response': noUnescapedHtmlResponseRule } } },
      rules: { 's/no-unescaped-html-response': 'error' },
    },
  ];
  const parsed = (code: string): SourceCode => {
    expect(linter.verify(code, config as never)).toHaveLength(0);
    return linter.getSourceCode();
  };
  const lines = (count: number, line: (index: number) => string): string => Array.from({ length: count }, (_, i) => line(i)).join('\n');
  const reads = (count: number): string => `res.send('<p>' + [${lines(count, () => '`${items.length}`,')}].join('') + '</p>');`;
  const lint = (sourceCode: SourceCode): void => {
    expect(linter.verify(sourceCode, config as never)).toHaveLength(0);
  };

  it('scales near-linearly with the reads and the callers of one parameter', () => {
    const file = (count: number): SourceCode =>
      parsed(`function page(items, res) { ${reads(count)} }\n${lines(count, (i) => `page(db.list${String(i)}(), res);`)}`);
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);

  it('scales near-linearly with the reads and the writes of one binding', () => {
    const file = (count: number): SourceCode =>
      parsed(`export function h(req, res, db) { let items = db.all(); ${lines(count, (i) => `items.push(db.one(${String(i)}));`)} ${reads(count)} }`);
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);

  it('follows a binding read twice at every step once', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `export function h(req, res, a0) { ${lines(count, (i) => `const a${String(i + 1)} = a${String(i)} || a${String(i)};`)} res.send(\`<p>\${a${String(count)}.length}</p>\`); }`,
      );
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);
});
