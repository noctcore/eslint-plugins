import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

/*
 * A `.length` read asks what the object may be, over the bindings, calls and
 * callers of the file. These shapes repeat that work: many reads of one
 * parameter with many callers (every read visits every caller unless the answer
 * is kept per binding), a chain of bindings each read twice
 * (`const b = a || a`, exponential unless a binding is followed once), many
 * reads of one binding with many writes, many keys of one object that is used
 * all over the file, objects whose count is made of the
 * counts of other objects (exponential unless each is judged once and all of
 * them share one budget of steps), and functions that hand an object to each
 * other (exponential when every path of calls is walked). Each sample lints a
 * file that is already parsed, so it times the rule and not the parser. The
 * reads sit in one template, because the rule's own cost for many separate
 * response calls in one function is not linear.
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
  const lintAny = (sourceCode: SourceCode): void => {
    linter.verify(sourceCode, config as never);
  };

  it('scales near-linearly with the reads and the callers of one parameter', () => {
    const file = (count: number): SourceCode =>
      parsed(`function page(items, res) { ${reads(count)} }\n${lines(count, (i) => `page(db.list${String(i)}(), res);`)}`);
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);

  it('scales near-linearly with the reads and the writes of one binding', () => {
    const file = (count: number): SourceCode =>
      parsed(`export function h(req, res, db) { let items = db.all(); ${lines(count, (i) => `items = db.one(${String(i)});`)} ${reads(count)} }`);
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);

  it('follows a binding read twice at every step once', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `export function h(req, res, a0) { ${lines(count, (i) => `const a${String(i + 1)} = a${String(i)} || a${String(i)};`)} res.send(\`<p>\${a${String(count)}.length}</p>\`); }`,
      );
    expectLinearScaling(file(50), file(400), lint);
  }, 60_000);

  it('judges the counts a count is made of once', () => {
    const file = (count: number): SourceCode => {
      const code = `const a0 = () => ({ size: 1 });\n${lines(count, (i) => `const a${String(i + 1)} = () => ({ size: a${String(i)}().size + a${String(i)}().size });`)}\nexport function h(req, res) { res.send(\`<p>\${a${String(count)}().size}</p>\`); }`;
      linter.verify(code, [{}] as never);
      return linter.getSourceCode();
    };
    expectLinearScaling(file(2), file(16), lintAny);
  }, 60_000);

  it('judges a count written inside another count within one budget', () => {
    const file = (count: number): SourceCode => {
      linter.verify(
        `export function h(req, res, rows) { res.send(\`<p>\${${'({ length: '.repeat(count)}rows.x${' }).length'.repeat(count)}}</p>\`); }`,
        [{}] as never,
      );
      return linter.getSourceCode();
    };
    // The rule reads such a chain once per level, so the work grows with the cube of the depth (64 times
    // here). Without the shared budget it grows about threefold per level (some 20,000 times).
    expectLinearScaling(file(3), file(12), lintAny, { scale: 4, maxRatio: 200 });
  }, 60_000);

  it('follows an object through functions that hand it to each other', () => {
    const file = (count: number): SourceCode =>
      parsed(
        `function render(node, state) { switch (node.type) { ${lines(count, (i) => `case ${String(i)}: return n${String(i)}(node, state);`)} } return ''; }
        ${lines(count, (i) => `function n${String(i)}(node, state) { return node.children.map((c) => render(c, state)).join(''); }`)}
        export function h(req, res, db) { const state = { notes: [] }; render(db.doc(), state); res.send(\`<p>\${state.notes.length}</p>\`); }`,
      );
    expectLinearScaling(file(8), file(64), lint);
  }, 60_000);

  it('asks for the routes from the request once per binding', () => {
    const destructured = (count: number, before: string, object: (index: number) => string): SourceCode =>
      parsed(
        `export function h(req, res, db) { const rows = db.all(req.query.q); const view = {}; ${lines(count, (i) => `${before.replaceAll('$', String(i))} const { length: n${String(i)} } = ${object(i)};`)} res.send('<p>' + [${lines(count, (i) => `n${String(i)},`)}].join('') + '</p>'); }`,
      );
    expectLinearScaling(destructured(50, '', () => 'rows'), destructured(400, '', () => 'rows'), lint);
    const kept = (count: number): SourceCode => destructured(count, 'view.k$ = db.one($);', (i) => `view.k${String(i)}`);
    expectLinearScaling(kept(50), kept(400), lint);
  }, 60_000);

  it('finds the writes to an object, and the calls of its functions, by key', () => {
    const file = (count: number, before: string, line: (index: number) => string, outside = ''): SourceCode =>
      parsed(
        `${outside} export function h(req, res, db) { ${before} ${lines(count, line)} res.send('<p>' + [${lines(count, (i) => `n${String(i)},`)}].join('') + '</p>'); }`,
      );
    // Every call of `view` uses the object again.
    const called = (count: number): SourceCode =>
      file(count, 'const view = {};', (i) => `view.k${String(i)} = db.one(${String(i)}); view.log(${String(i)}); const { length: n${String(i)} } = view.k${String(i)};`);
    expectLinearScaling(called(50), called(400), lint);
    const methods = (count: number): SourceCode =>
      file(
        count,
        '',
        (i) => `const { length: n${String(i)} } = o.m${String(i)}(${String(i)});`,
        `const o = { ${lines(count, (i) => `m${String(i)}(x) { return other.one(${String(i)}, x); },`)} };`,
      );
    expectLinearScaling(methods(50), methods(400), lint);
  }, 60_000);
});
