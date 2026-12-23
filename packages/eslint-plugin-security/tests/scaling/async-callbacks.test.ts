import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';

/*
 * One text handed to `async` callbacks: every sink asks whether the value is a primitive, and
 * the answer is looked for a fixed number of names and operands deep. Unless a case says otherwise,
 * no check precedes the sinks, so the walk to the value is all that is timed.
 * Each sample lints a parsed file, so it times the rule and not the parser.
 */
describe('no-user-controlled-fetch-url: many sinks behind async callbacks', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    { plugins: { s: { rules: { url: noUserControlledFetchUrlRule } } }, rules: { 's/url': 'error' } },
  ];
  const lint = (code: string | SourceCode, reports: number): void => {
    expect(linter.verify(code, config as never)).toHaveLength(reports);
  };
  const handler = (body: string): string =>
    `export async function h(req) { const u = String(req.body.url); ${body} }`;
  const many = (count: number, line: (index: number) => string): string => Array.from({ length: count }, (_, i) => line(i)).join('\n');
  const scales = (code: (count: number) => string, reports: (count: number) => number, small: number, large: number): void => {
    const parsed = (count: number): { count: number; sourceCode: SourceCode } => {
      lint(code(count), reports(count));
      return { count, sourceCode: linter.getSourceCode() };
    };
    expectLinearScaling(parsed(small), parsed(large), ({ count, sourceCode }) => lint(sourceCode, reports(count)), {
      scale: large / small,
    });
  };

  it('stays near-linear in sinks of one callback', () => {
    scales((count) => handler(`await Promise.resolve(u).then(async (r) => { ${many(count, () => 'await fetch(r);')} });`), (count) => count, 15, 120);
  }, 60_000);

  it('stays near-linear in callbacks that receive one value', () => {
    scales((count) => handler(many(count, () => 'await Promise.resolve(u).then(async (r) => { await fetch(r); });')), (count) => count, 15, 120);
  }, 60_000);

  // Past the number of moves the walk follows, so the call reports.
  it('stays near-linear in nested callbacks', () => {
    const nested = (count: number): string =>
      many(count, (i) => `await Promise.resolve(r${i}).then(async (r${i + 1}) => {`) + ` await fetch(r${count}); ` + '});'.repeat(count);
    scales((count) => handler(`const r0 = u; ${nested(count)}`), () => 1, 10, 20);
  }, 60_000);

  // Each name is read twice from the one before it, so a walk without a limit doubles per name.
  it('stays near-linear in names with a fallback', () => {
    const chain = (count: number): string => many(count, (i) => `const r${i + 1} = r${i} ?? r${i};`);
    scales(
      (count) => handler(`const r0 = u; ${chain(count)} await Promise.resolve(r${count}).then(async (v) => { await fetch(v); });`),
      () => 1,
      6,
      12,
    );
  }, 60_000);

  const raw = (body: string): string => `export async function h(req, evil) { const r0 = req.body.url; ${body} }`;
  const handedOn = (value: string): string => `await Promise.resolve(${value}).then(async (v) => { await fetch(v); });`;

  // A raw value is never found to be a primitive, so a walk without a limit runs to the first name.
  it('stays near-linear in a long chain of raw names', () => {
    const chain = (count: number): string => many(count, (i) => `const r${i + 1} = r${i} || '';`);
    scales((count) => raw(`${chain(count)} ${handedOn(`r${count}`)}`), () => 1, 300, 2400);
  }, 60_000);

  // Asking whether a check proves a name a string reads the statements before it.
  it('stays near-linear in raw names with a check before each one', () => {
    const chain = (count: number): string =>
      many(count, (i) => `if (!LIST.includes(evil.a${i})) return; const r${i + 1} = r${i};`);
    scales((count) => raw(`${chain(count)} ${handedOn(`r${count}`)}`), () => 1, 400, 3200);
  }, 60_000);

  it('stays near-linear in a choice between raw names with a check for each one', () => {
    const checks = (count: number): string => many(count, (i) => `const x${i} = evil.a${i}; if (!LIST.includes(x${i})) return;`);
    const choice = (count: number): string => `${Array.from({ length: count }, (_, i) => `x${i}`).join(' || ')} || r0`;
    scales((count) => raw(`${checks(count)} ${handedOn(choice(count))}`), () => 1, 50, 400);
  }, 60_000);

  // Each name is read many times in the next one, so a walk that forgets multiplies per name.
  it('stays near-linear in values that read one name many times', () => {
    const chain = (count: number): string => many(3, (i) => `const r${i + 1} = ${Array.from({ length: count }, () => `r${i}`).join(' - ')};`);
    scales((count) => handler(`const r0 = u; ${chain(count)} ${handedOn('r3')}`), () => 1, 5, 40);
  }, 60_000);

  // Each parameter is read many times in the value its callback hands on, so a walk that forgets multiplies per callback.
  it('stays near-linear in nested callbacks that read their parameter many times', () => {
    const nested = (count: number, level: number): string => {
      const value = level === 0 ? 'u' : Array.from({ length: count }, () => `r${level - 1}`).join(' - ');
      return `await Promise.resolve(${value}).then(async (r${level}) => { ${level === 3 ? 'await fetch(r3);' : nested(count, level + 1)} });`;
    };
    scales((count) => handler(nested(count, 0)), () => 1, 10, 80);
  }, 60_000);

  // The options of a sanitizer read each name many times. Answers are kept for a parsed file, so each run parses its own.
  it('stays near-linear in names read many times in the options of a sanitizer', () => {
    const chain = (count: number): string =>
      many(4, (i) => `const r${i + 1} = sanitizeHtml('x', { t: [${Array.from({ length: count }, () => (i === 0 ? 'u' : `r${i}`)).join(', ')}] });`);
    const code = (count: number): string => `import sanitizeHtml from 'sanitize-html'; ${handler(`${chain(count)} ${handedOn('r4')}`)}`;
    expectLinearScaling(code(10), code(80), (text) => lint(text, 1), { scale: 8 });
  }, 60_000);

  // Each name asks the statements before it whether a check proves it a string. Each run parses its own file here too.
  it('stays near-linear in one value made from many checked names', () => {
    const names = (count: number): string => many(count, (i) => `const x${i} = req.query.a${i}; if (typeof x${i} !== 'string') return;`);
    const value = (count: number): string => `String([${Array.from({ length: count }, (_, i) => `x${i}`).join(', ')}])`;
    const code = (count: number): string => handler(`${names(count)} ${handedOn(value(count))}`);
    expectLinearScaling(code(300), code(2400), (text) => lint(text, 1), { scale: 8 });
  }, 60_000);

  it('stays near-linear in values that read one URL object many times', () => {
    const value = `\`${'${o.href}'.repeat(60)}\``;
    const code = (count: number): string => handler(`const o = new URL(u); ${many(count, () => handedOn(value))}`);
    expectLinearScaling(code(20), code(160), (text) => lint(text, text.split('await fetch').length - 1), { scale: 8 });
  }, 60_000);

  // Every sink asks about the same long value.
  it('stays near-linear in sinks of a callback that receives one long value', () => {
    const long = (count: number): string => `String((() => { ${'a();'.repeat(20 * count)} return req.body.url; })())`;
    scales(
      (count) => handler(`await Promise.resolve(${long(count)}).then(async (r) => { ${many(count, () => 'await fetch(r);')} });`),
      (count) => count,
      15,
      120,
    );
  }, 60_000);

  it('stays near-linear in callbacks that receive one long value', () => {
    const value = (count: number): string => `const t = ${Array.from({ length: count }, (_, i) => `req.a${i}`).join(' - ')};`;
    scales((count) => handler(`${value(count)} ${many(count, () => handedOn('t'))}`), (count) => count, 15, 120);
  }, 60_000);
});
