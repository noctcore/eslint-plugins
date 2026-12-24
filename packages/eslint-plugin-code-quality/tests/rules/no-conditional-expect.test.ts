import { ruleTester } from '@noctcore/eslint-test-utils';
import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noConditionalExpectRule } from '../../src/rules/no-conditional-expect';

/** The names the `catch` cases check against, as the imports a real test file would have. */
const IMPORTS =
  "import { LoadError } from './errors'; import * as errors from './errors'; import assert from 'node:assert'; import * as chai from 'chai'; ";

describe('no-conditional-expect performance', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    {
      plugins: {
        'noctcore-code-quality': { rules: { 'no-conditional-expect': noConditionalExpectRule } },
      },
      rules: { 'noctcore-code-quality/no-conditional-expect': 'error' as const },
    },
  ];
  const source = (count: number): string =>
    `${IMPORTS}it('x', () => { try { ${'load(); '.repeat(count)}expect.unreachable(); } catch (e) { ` +
    `expect(e).toBeInstanceOf(LoadError); ${'expect(e.code).toBe(1); '.repeat(count)}} });`;

  it('reads a `try` once for all the assertions of its `catch`', () => {
    expectLinearScaling(source(500), source(4_000), (code) => {
      linter.verify(code, config);
    });
  }, 60_000);
});

ruleTester.run('no-conditional-expect', noConditionalExpectRule, {
  valid: [
    { code: "it('adds', () => { expect(add(1, 2)).toBe(3); });" },
    // Top-level expect: the ancestor walk climbs past Program, whose parent is
    // null at runtime although the types say undefined.
    { code: 'expect(setup()).toBe(true);' },
    // A suite-level loop that generates tests: every expect runs in its own test.
    {
      code: `
        describe('cases', () => {
          for (const c of cases) {
            it(c.name, () => { expect(parse(c.input)).toEqual(c.output); });
          }
        });
      `,
    },
    {
      code: `
        if (process.env.SLOW) {
          test('slow path', () => { expect(run()).toBe(1); });
        }
      `,
    },
    // The expect is the condition, not the branch body.
    { code: "it('x', () => { if (expect(a).toBe(1)) { log(); } });" },
    { code: "it('x', () => { expect(a ?? b).toBe(1); });" },
    // An assertion-count guard makes a skipped branch fail the test.
    {
      code: `
        it('rejects', async () => {
          expect.assertions(1);
          try { await load(); } catch (error) { expect(error).toBeInstanceOf(LoadError); }
        });
      `,
    },
    {
      code: "it('x', () => { expect.hasAssertions(); if (a) { expect(a).toBe(1); } });",
    },
    // Supertest's `.expect(200)` chain is not a test assertion call.
    { code: "it('x', async () => { if (auth) { await request(app).get('/').expect(200); } });" },
    // Loops are not conditional by default: table-driven loops are idiomatic.
    { code: "it('all', () => { for (const row of rows) { expect(row.id).toBeGreaterThan(0); } });" },
    { code: "it('x', () => { for (const p of ['B', 'C']) { if (p) { log(p); } expect(f(p)).toBe(1); } });" },
    // Branches are not checked by default: narrowing, both arms and filters are quiet.
    { code: "it('x', () => { expect(r.ok).toBe(true); if (r.ok) { expect(r.value).toBe(1); } });" },
    { code: "it('x', () => { if (admin) { expect(links).toContain('a'); return; } expect(links).not.toContain('a'); });" },
    { code: "it('x', () => { switch (kind) { case 'a': expect(a).toBe(1); break; } });" },
    { code: "it('x', () => { flag ? expect(a).toBe(1) : expect(b).toBe(1); ready && expect(c).toBe(1); });" },
    { code: "function check(reply, headers) { if (headers) { expect(reply.headers).toEqual(headers); } }" },
    // The `try` fails on purpose, and the `catch` first requires a class the runner's failure is not.
    ...[
      'expect.unreachable()',
      "expect.fail('no')",
      "assert.fail('no')",
      "fail('no')",
      'expect(true).toBe(false)',
    ].map((failure) => ({
      code: `${IMPORTS}it('x', async () => { try { await load(); ${failure}; } catch (error) { expect(error).toBeInstanceOf(LoadError); expect(error.code).toBe(1); } });`,
    })),
    {
      code: `${IMPORTS}it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e as Error).toBeInstanceOf(errors.Missing); } });`,
    },
    {
      code: "import LoadError = require('./load-error'); it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });",
    },
    {
      code: "import errors = require('./errors'); it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(errors.LoadError); } });",
    },
    {
      code: "class LoadError extends Error {} it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });",
    },
    // The `try` always throws, and the `catch` compares something of the error.
    ...[
      "throw new Error('expected')",
      "fail('no')",
      'expect.unreachable()',
    ].flatMap((failure) =>
      [
        "expect(e.message).toBe('x');",
        "expect(e.message).toMatch(/x/);",
        "expect((e as Error).toString()).toEqual('x');",
        "expect(e?.response.status).toStrictEqual(404);",
        "expect(String(e)).toContain('x');",
        "expect(e).toMatchObject({ code: 'x' });",
        "expect(e.message).toMatchInlineSnapshot(`\"x\"`);",
        "expect(e).not.toBeNull(); expect(e.message).toContain('x');",
      ].map((body) => ({
        code: `it('x', async () => { try { await load(); ${failure}; } catch (e) { ${body} } });`,
      })),
    ),
    { code: "it('x', () => { try { load(); throw new Error('no'); } catch (e) { expect(e).toMatchObject({ code: 'x', message: expect.any(String) }); } });" },
    // A `try` that ends in an assertion has asserted when nothing is thrown.
    { code: "it('x', async () => { try { const r = await load(); expect(r).toBe(1); } catch (e) { expect(e.status).toBe(404); } });" },
    { code: "it('x', async () => { try { await expect(load()).resolves.not.toBe(0); } catch (e) { expect(e.status).toBe(404); } });" },
  ],
  invalid: [
    // The class arrives in a variable or a table row, which can hold `Error` itself.
    ...[
      "it.each([Error, RangeError])('x', (cls) => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(cls); } });",
      "const Base = Error; it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(Base); } });",
      "const errors = { Base: Error }; it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(errors.Base); } });",
      "it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(RangeError); } });",
    ].map((code) => ({ code, errors: [{ messageId: 'conditionalExpect' as const }] })),
    { code: `${IMPORTS}it('x', async () => { try { const r = await load(); if (!r) return; expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    { code: `${IMPORTS}it('x', () => { for (const c of cases) { try { if (c.skip) continue; expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } } });`, errors: [{ messageId: 'conditionalExpect' }] },
    { code: `${IMPORTS}it('x', () => { try { check(); assert.fail('no'); } catch (e) { expect(e).toBeInstanceOf(assert.AssertionError); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    { code: `${IMPORTS}it('x', () => { try { check(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(chai.AssertionError); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    { code: `${IMPORTS}it('x', () => { try { check(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(globalThis.Error); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    // A renamed import is still the runner's own error, and so may be a static member of a class.
    ...[
      "import { AssertionError as Failure } from 'node:assert'; it('x', () => { try { check(); assert.fail('no'); } catch (e) { expect(e).toBeInstanceOf(Failure); } });",
      "import { 'AssertionError' as Failure } from 'node:assert'; it('x', () => { try { check(); assert.fail('no'); } catch (e) { expect(e).toBeInstanceOf(Failure); } });",
      "class Errors { static Base = Error; } it('x', () => { try { check(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(Errors.Base); } });",
      "import * as errs from 'node:assert'; import Failure = errs.AssertionError; it('x', () => { try { check(); assert.fail('no'); } catch (e) { expect(e).toBeInstanceOf(Failure); } });",
      // This `fail` returns, so the test can pass without an assertion.
      `${IMPORTS}const fail = (m) => console.log(m); it('x', () => { try { check(); fail('no'); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`,
      `${IMPORTS}import { fail } from './helpers'; it('x', () => { try { check(); fail('no'); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`,
    ].map((code) => ({ code, errors: [{ messageId: 'conditionalExpect' as const }] })),
    // A runner without the failing helper throws one of these from the call itself.
    { code: `${IMPORTS}it('x', () => { try { check(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(TypeError); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    { code: `${IMPORTS}it('x', () => { try { check(); fail('no'); } catch (e) { expect(e).toBeInstanceOf(ReferenceError); } });`, errors: [{ messageId: 'conditionalExpect' }] },
    // The runner's own failure is an `Error`, so this `catch` accepts it.
    {
      code: `${IMPORTS}it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(Error); } });`,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // Nothing in the `catch` would turn the runner's own failure down.
    ...[
      'expect(e).toBeDefined();',
      'expect(e).not.toBeNull();',
      "expect(e.message).not.toBe('x');",
      'expect(e.message).toEqual(expect.any(String));',
      'expect(e).toMatchObject({ message: expect.any(String) });',
      'expect(e).toEqual({ error: { message: expect.anything() } });',
      'expect(e).toMatchObject({});',
      "expect(e.name).toBe('Error');",
      'expect(e.constructor).toBe(Error);',
      'expect(e.code).toBe(void 0);',
      'expect(e).toBe(e);',
      'expect(e.code).toBe(undefined);',
      'expect(e.message).toThrow();',
      "expect(calls).toEqual(['a']);",
      'expect(isLoadError(e)).toBe(true);',
      "if (e.code) { expect(e.code).toBe('x'); }",
      "if (!e.code) return; expect(e.code).toBe('x');",
    ].map((body) => ({
      code: `it('x', () => { try { load(); throw new Error('expected'); } catch (e) { ${body} } });`,
      errors: [{ messageId: 'conditionalExpect' as const }],
    })),
    // The `try` neither throws nor asserts when nothing goes wrong.
    ...[
      'load();',
      'load(); expect(spy);',
      'if (a) { throw new Error(); } load();',
      'const r = load(); if (!r) return; expect(r).toBe(1);',
      'expect(load()).toBe(1); log();',
      'expect(load()).resolves.toBe(1);',
      "expect(load()).rejects.toThrow('x');",
      "expect(load()).to.be.rejectedWith('x');",
      'expect(load()).to.be.rejected.notify(done);',
      'expect(load()).to.be.fulfilled.notify(done);',
      'expect(load()).to.become(1);',
    ].map((body) => ({
      code: `it('x', () => { try { ${body} } catch (e) { expect(e.message).toBe('x'); } });`,
      errors: [{ messageId: 'conditionalExpect' as const }],
    })),
    // The `try` ends in an assertion, but this `catch` would take its failure.
    {
      code: "it('x', () => { try { expect(load()).toBe(1); } catch (e) { expect(e).toBeDefined(); } });",
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // The failing assertion is not the last statement that can be reached.
    {
      code: `${IMPORTS}it('x', () => { try { if (a) { expect.unreachable(); } load(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // A literal assertion that passes is no failure.
    {
      code: `${IMPORTS}it('x', () => { try { load(); expect(true).toBe(true); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // `checkBranches` reports every `catch`.
    {
      code: `${IMPORTS}it('x', () => { try { load(); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(LoadError); } });`,
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { if (result.ok) { expect(result.value).toBe(1); } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { flag ? expect(a).toBe(1) : noop(); });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { ready && expect(a).toBe(1); });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { switch (kind) { case 'a': expect(a).toBe(1); break; } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: `
        it('rejects', async () => {
          try { await load(); } catch (error) { expect(error).toBeInstanceOf(LoadError); }
        });
      `,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // Configured: loops count as conditional (the loop may run zero times).
    {
      code: "it('all', () => { for (const row of rows) { expect(row.id).toBeGreaterThan(0); } });",
      options: [{ checkLoops: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { while (next()) { expect(cur).toBeTruthy(); } });",
      options: [{ checkLoops: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // A branch inside a loop is conditional either way.
    {
      code: "it('x', () => { for (const o of outcomes) { if (o.failed) { expect(o.reason).toBe('x'); } } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // A callback inside a branch is still conditional.
    {
      code: "it('x', () => { if (items) { items.forEach((i) => expect(i).toBe(1)); } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // A guard in a different test does not cover this one.
    {
      code: `
        it('a', () => { expect.assertions(1); expect(1 + 1).toBe(2); });
        it('b', () => { if (x) { expect(x).toBe(1); } });
      `,
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    {
      code: "it('x', () => { if (a) { t.expect(a).toBe(1); } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // Nothing fails when no error is thrown, whatever ran before the `try`.
    {
      code: `
        it('rejects', async () => {
          expect(ready).toBe(true);
          try { await load(); } catch (error) { expect(error).toBeInstanceOf(LoadError); }
        });
      `,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // A `try` that ends with a throw, behind an `if` on a value nothing asserted.
    {
      code: `
        it('rejects', async () => {
          if (handler) {
            try { await handler.load(); throw new Error('expected'); } catch (error) { expect(error).toBeDefined(); }
          }
        });
      `,
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // An `if` inside a `catch` is still inside the `catch`.
    {
      code: "it('x', async () => { try { await load(); } catch (e) { if (e.code) { expect(e.code).toBe(1); } } });",
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // The test's own failure passes these, also behind a type wrapper.
    ...[
      'expect(e).toMatchObject({ message: expect.any(String) } as any)',
      'expect(e.message).toEqual(expect.any(String) as string)',
      'expect(e.code).toBe(undefined as any)',
      'expect(e).toBe(e as Error)',
      'expect(e.message).toBe(e.message)',
    ].map((assertion) => ({
      code: `it('x', async () => { try { await load(); throw new Error('should throw'); } catch (e) { ${assertion}; } });`,
      errors: [{ messageId: 'conditionalExpect' as const }],
    })),
    // An `.eventually` that is not awaited has checked nothing when the `try` ends.
    {
      code: "it('x', () => { try { expect(load()).to.eventually.equal(1); } catch (e) { expect(e.message).toBe('bad'); } });",
      errors: [{ messageId: 'conditionalExpect' }],
    },
    // Checked branches: an `else` is not covered by the assertion on the condition.
    {
      code: "it('x', () => { expect(r.ok).toBe(true); if (r.ok) { log(r); } else { expect(r.error).toBe(1); } });",
      options: [{ checkBranches: true }],
      errors: [{ messageId: 'conditionalExpect' }],
    },
  ],
});
