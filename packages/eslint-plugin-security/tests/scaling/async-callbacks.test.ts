import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';

/*
 * One checked value handed to `async` callbacks: every sink asks whether other code receives the
 * value or the parameter, and each answer is kept per name. Each sample lints a parsed file, so it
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
    `const HOSTS = ['a.example.com']; export async function h(req) { const u = req.body.url; if (!HOSTS.includes(new URL(u).hostname)) return; ${body} }`;
  const many = (count: number, line: (index: number) => string): string => Array.from({ length: count }, (_, i) => line(i)).join('\n');
  const scales = (code: (count: number) => string, reports: (count: number) => number, small: number, large: number): void => {
    const parsed = (count: number): { count: number; sourceCode: SourceCode } => {
      lint(code(count), reports(count));
      return { count, sourceCode: linter.getSourceCode() };
    };
    expectLinearScaling(parsed(small), parsed(large), ({ count, sourceCode }) => lint(sourceCode, reports(count)));
  };

  it('stays near-linear in sinks of one callback', () => {
    scales((count) => handler(`await Promise.resolve(u).then(async (r) => { ${many(count, () => 'await fetch(r);')} });`), () => 0, 25, 200);
  }, 60_000);

  it('stays near-linear in callbacks that receive one value', () => {
    scales((count) => handler(many(count, () => 'await Promise.resolve(u).then(async (r) => { await fetch(r); });')), (count) => count, 25, 200);
  }, 60_000);

  // Past the number of moves the walk follows, so the call reports.
  it('stays near-linear in nested callbacks', () => {
    const nested = (count: number): string =>
      many(count, (i) => `await Promise.resolve(r${i}).then(async (r${i + 1}) => {`) + ` await fetch(r${count}); ` + '});'.repeat(count);
    scales((count) => handler(`const r0 = u; ${nested(count)}`), () => 1, 10, 80);
  }, 60_000);
});
