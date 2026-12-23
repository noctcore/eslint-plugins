import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';

/*
 * One checked value handed to `async` callbacks: every sink asks whether the value can change, here
 * or through the parameter, and each answer is kept. Each sample lints a parsed file, so it
 * times the rule and not the parser.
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
    `const HOSTS = ['a.example.com']; export async function h(req) { const u = String(req.body.url); if (!HOSTS.includes(new URL(u).hostname)) return; ${body} }`;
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
    scales((count) => handler(`await Promise.resolve(u).then(async (r) => { ${many(count, () => 'await fetch(r);')} });`), () => 0, 15, 120);
  }, 60_000);

  it('stays near-linear in callbacks that receive one value', () => {
    scales((count) => handler(many(count, () => 'await Promise.resolve(u).then(async (r) => { await fetch(r); });')), () => 0, 15, 120);
  }, 60_000);

  // Each element is a name of the value, and each of them reads every use of the parameter.
  it('stays near-linear in one array that lists the value many times', () => {
    const listed = (count: number): string => `[${many(count, () => 'u,')}].forEach((v) => { ${many(count, () => 'log(v);')} }); fetch(u);`;
    scales((count) => handler(listed(count)), () => 0, 100, 800);
  }, 60_000);

  // Past the number of moves the walk follows, so the call reports.
  it('stays near-linear in nested callbacks', () => {
    const nested = (count: number): string =>
      many(count, (i) => `await Promise.resolve(r${i}).then(async (r${i + 1}) => {`) + ` await fetch(r${count}); ` + '});'.repeat(count);
    scales((count) => handler(`const r0 = u; ${nested(count)}`), () => 1, 10, 20);
  }, 60_000);

  // Each name is read twice from the one before it, so an answer that is not kept doubles per name.
  it('stays near-linear in names with a fallback', () => {
    const chain = (count: number): string => many(count, (i) => `const r${i + 1} = r${i} ?? r${i};`);
    scales(
      (count) => handler(`const r0 = u; ${chain(count)} await Promise.resolve(r${count}).then(async (v) => { await fetch(v); });`),
      () => 1,
      6,
      12,
    );
  }, 60_000);
});
