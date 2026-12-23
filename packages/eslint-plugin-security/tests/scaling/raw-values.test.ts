import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

/*
 * For a value that may be a raw request field, every guard asks what can change it: a walk over
 * the reads of its names, into the helpers they are handed to, and over the uses they reach. Each
 * sample lints from source, so the per-file caches start cold.
 */
describe('no-user-controlled-redirect: the search for changes of a raw value stays linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } }, rules: { 's/redirect': 'error' } }];
  const reports = (code: string): number => {
    const messages = linter.verify(code, config as never);
    expect(messages.filter((message) => message.fatal === true)).toEqual([]);
    return messages.length;
  };
  const times = (count: number, line: (index: number) => string): string =>
    Array.from({ length: count }, (_, index) => line(index)).join(' ');
  const handler = (body: string): string =>
    String.raw`const RE = /^\/[a-z]+$/; app.get('/x', async (req, res) => { ${body} });`;
  const checked = 'const x = req.query.next; if (!RE.test(x)) return;';

  const expectLinear = (source: (size: number) => string, small: number, expected: (size: number) => number, maxRatio?: number): void => {
    const inputs = [source(small), source(8 * small)] as const;
    expect(inputs.map(reports)).toEqual([expected(small), expected(8 * small)]);
    const lint = (code: string): void => {
      linter.verify(code, config as never);
    };
    expectLinearScaling(inputs[0], inputs[1], lint, maxRatio === undefined ? {} : { maxRatio });
  };

  it('walks each helper once when every one calls the next twice', () => {
    // Without the per-parameter cache the large input walks the last helper of a chain 2 ** 16
    // times.
    const chains = (depth: number): string =>
      times(3, (chain) => {
        const name = (index: number): string => `f${String(chain)}_${String(index)}`;
        return `${times(depth, (index) => `function ${name(index)}(p) { ${name(index + 1)}(p); ${name(index + 1)}(p); }`)} function ${name(depth)}(p) { p.push('//e'); } app.get('/${String(chain)}', (req, res) => { ${checked} ${name(0)}(x); res.redirect(x); });`;
      });
    expectLinear((depth) => String.raw`const RE = /^\/[a-z]+$/; ${chains(depth)}`, 2, () => 3);
  }, 60_000);

  it.each([
    ['bare', (next: string) => `if (p) return ${next}; return ${next};`],
    ['in two holders', (next: string) => `if (p) return [${next}]; return { v: ${next} };`],
    ['under two keys', (next: string) => `return { a: ${next}, b: ${next} };`],
  ])('keeps each returned path once when every helper returns the next twice, %s', (_, body) => {
    // One entry per return would double the list at every helper: 2 ** 16 paths for the large input.
    const chain = (depth: number): string =>
      `${times(depth, (index) => `function f${String(index + 1)}(p) { ${body(`f${String(index)}(p)`)} }`)} function f0(p) { return p; }`;
    expectLinear((depth) => `${chain(depth)} ${handler(`${checked} mutate(f${String(depth)}(x)); res.redirect(x);`)}`, 2, () => 1);
  }, 60_000);

  it('holds the changes against the uses once, not once per guard and sink', () => {
    const line = (index: number): string => {
      const id = String(index);
      return `if (b${id}) { logger.info(x); return; } if (c${id}) return res.redirect(a);`;
    };
    // Every sink reads the guards before it, so this is quadratic (64) at best. With each guard
    // walking the changes and uses again it is about 440.
    expectLinear((count) => handler(`${checked} const a = x; ${times(count, line)}`), 3, () => 0, 100);
  }, 60_000);

  it('reads many proven fields of one body', () => {
    const field = (index: number): string => {
      const name = `x${String(index)}`;
      return `if (typeof body.${name} !== 'string') return; const ${name} = body.${name}; if (!RE.test(${name})) return; logger.info(${name}); res.redirect(${name});`;
    };
    expectLinear((count) => handler(`const body = req.body; ${times(count, field)}`), 8, () => 0);
  }, 60_000);

  it('follows a store through a chain of names for one object, each with a store of its own', () => {
    const name = (index: number): string => `const f${String(index + 1)} = f${String(index)}; f${String(index + 1)}.v = x;`;
    expectLinear((count) => handler(`${checked} const f0 = {}; ${times(count, name)} res.redirect(x);`), 12, () => 0);
  }, 60_000);

  it('reads the console object once for many calls', () => {
    const line = (index: number): string => `window.console.error('${String(index)}'); start().catch(console.error); console.log(x);`;
    expectLinear((count) => handler(`${checked} ${times(count, line)} res.redirect(x);`), 25, () => 0);
  }, 60_000);

  it('holds many uses of a body against each proven field once', () => {
    const field = (index: number): string => {
      const name = `x${String(index)}`;
      return `const { o${String(index)} } = body; save(body); if (typeof body.${name} !== 'string') return; const ${name} = body.${name}; if (!RE.test(${name})) return; logger.info(${name}); res.redirect(${name});`;
    };
    // Each field reads every use of the body, which is quadratic (64) at best.
    expectLinear((count) => handler(`const body = req.body; ${times(count, field)}`), 6, () => 0, 100);
  }, 60_000);

  it('reads many comparisons after a change', () => {
    expectLinear((count) => handler(`${checked} mutate(x); ${times(count, (index) => `if (x === y${String(index)}) return;`)} res.redirect(x);`), 12, () => 1);
  }, 60_000);

  it('reads many fields of one request', () => {
    const field = (index: number): string => {
      const name = `x${String(index)}`;
      return `const ${name} = req.query.f${String(index)}; if (!RE.test(${name})) return; res.redirect(${name});`;
    };
    expectLinear((count) => handler(times(count, field)), 12, () => 0);
  }, 60_000);
});
