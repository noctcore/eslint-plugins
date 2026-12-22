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

  const expectLinear = (source: (size: number) => string, small: number, expected: (size: number) => number): void => {
    const inputs = [source(small), source(8 * small)] as const;
    expect(inputs.map(reports)).toEqual([expected(small), expected(8 * small)]);
    expectLinearScaling(inputs[0], inputs[1], (code) => {
      linter.verify(code, config as never);
    });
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

  it('looks for a string proof once per sink, not once per guard', () => {
    expectLinear((count) => handler(`${checked} mutate(x); ${times(count, (index) => `if (x === y${String(index)}) return;`)} res.redirect(x);`), 25, () => 1);
  }, 60_000);

  it('reads many fields of one request', () => {
    const field = (index: number): string => {
      const name = `x${String(index)}`;
      return `const ${name} = req.query.f${String(index)}; if (!RE.test(${name})) return; res.redirect(${name});`;
    };
    expectLinear((count) => handler(times(count, field)), 25, () => 0);
  }, 60_000);
});
