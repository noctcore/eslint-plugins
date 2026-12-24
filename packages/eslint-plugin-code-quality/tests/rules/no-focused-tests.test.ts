import { ruleTester } from '@noctcore/eslint-test-utils';

import { noFocusedTestsRule } from '../../src/rules/no-focused-tests';

ruleTester.run('no-focused-tests', noFocusedTestsRule, {
  valid: [
    { code: "it('runs', () => {});" },
    { code: "describe('suite', () => {});" },
    { code: "test('case', () => {});" },
    // A plain variable named `only` is not a focused test.
    { code: 'const only = true;' },
    // `.only` on something that is not a test runner is out of scope.
    { code: "queue.only('ignored');" },
    // A chained modifier whose root is not a runner is out of scope.
    { code: "db.batch.only('ignored');" },
    // A method named `fit` on some object is not the focused-test global.
    { code: "layout.fit('contain');" },
    // Reading it.only as a value focuses nothing (the RuleTester wiring).
    { code: 'RuleTester.itOnly = it.only;' },
    { code: 'const focus = describe.only;' },
    // A `fit` the file makes itself is some other function.
    { code: 'function fit(items) { return items; } fit([1]);' },
    { code: 'const fit = (items) => items; fit([1]);' },
    { code: 'const fit = model.getImplementation(); fit(rows);' },
    { code: 'const fit = state.numeric.getMockImplementation()!; fit(args);' },
    { code: 'function run(fit) { fit(rows); }' },
    { code: "import { fit } from './layout'; fit(box);" },
    { code: "import { fdescribe } from '../report'; fdescribe(rows);" },
    { code: "const { fit } = require('./layout'); fit(box);" },
    { code: "const { fit } = await import('./layout'); fit(box);" },
    { code: 'function fit(a: string): void; function fit(a: unknown): void {} fit(box);' },
    { code: 'export function fit(a: string): void; export function fit(a: unknown): void {} fit(box);' },
    // So is an `it` or a `test` the file declares as a function.
    { code: 'function test(a: string): void; function test(a: unknown): void {} test.only(1);' },
    { code: 'function test(value) { return value; } test.only(1);' },
  ],
  invalid: [
    // The runner's own function, however the file gets hold of it.
    ...[
      "import { fit } from '@jest/globals'; fit('runs', () => {});",
      "const { fit } = require('@jest/globals'); fit('runs', () => {});",
      "const fit = it.only; fit('runs', () => {});",
      "const { fit } = globalThis; fit('runs', () => {});",
      "declare const fit: (name: string, run: () => void) => void; fit('runs', () => {});",
      "declare function fit(name: string, run: () => void): void; fit('runs', () => {});",
      "declare function fit(name: string): void; declare function fit(name: string, run: () => void): void; fit('runs', () => {});",
      // A value the file only reads from somewhere can be the runner's function.
      "import * as j from '@jest/globals'; const { fit } = j; fit('runs', () => {});",
      "import * as j from '@jest/globals'; const fit = j.fit; fit('runs', () => {});",
      "import { it as base } from '@jest/globals'; const fit = base.only; fit('runs', () => {});",
      "const j = require('@jest/globals'); const { fit } = j; fit('runs', () => {});",
      "const { fit } = global; fit('runs', () => {});",
      "const { fit } = window; fit('runs', () => {});",
      "import { fit } from 'jasmine-core'; fit('runs', () => {});",
      "let fit; fit = it.only; fit('runs', () => {});",
      "const fit = flag ? it.only : it; fit('runs', () => {});",
    ].map((code) => ({
      code,
      errors: [{ messageId: 'focusedCall' as const, suggestions: [{ messageId: 'useBase' as const, output: code.replace("fit('runs'", "it('runs'") }] }],
    })),
    // A variable that is written again can hold the runner's function by then.
    {
      code: "let fit = () => {}; if (process.env.FOCUS) fit = it.only; fit('a', () => {});",
      errors: [{ messageId: 'focusedCall', suggestions: [{ messageId: 'useBase', output: "let fit = () => {}; if (process.env.FOCUS) fit = it.only; it('a', () => {});" }] }],
    },
    // A `test` from a fixture module or built on a runner is a runner.
    {
      code: "import { test } from './fixtures'; test.only('case', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "import { test } from './fixtures'; test('case', () => {});" }] }],
    },
    {
      code: "const test = base.extend({}); test.only('case', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "const test = base.extend({}); test('case', () => {});" }] }],
    },
    // A suite or a callback is handed the runner as a parameter.
    ...(
      [
        ["layer(Live)('Foo', (it) => { it.effect.only('a', run); });", "layer(Live)('Foo', (it) => { it.effect('a', run); });"],
        ["export function contract(test) { test.only('a', run); }", "export function contract(test) { test('a', run); }"],
        ["withFixtures(({ it }) => { it.only('a', run); });", "withFixtures(({ it }) => { it('a', run); });"],
      ] as const
    ).map(([code, output]) => ({
      code,
      errors: [{ messageId: 'focused' as const, suggestions: [{ messageId: 'removeOnly' as const, output }] }],
    })),
    // A chain that is called still focuses.
    {
      code: "it.only.each([1, 2])('case %i', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "it.each([1, 2])('case %i', () => {});" }] }],
    },
    {
      code: 'test.only.each`a | b`("case", () => {});',
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: 'test.each`a | b`("case", () => {});' }] }],
    },
    {
      code: "it.only('runs', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "it('runs', () => {});" }] }],
    },
    {
      code: "describe.only('suite', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "describe('suite', () => {});" }] }],
    },
    {
      code: "test.only('case', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "test('case', () => {});" }] }],
    },
    // Chained modifiers (vitest concurrent) still resolve to the root runner.
    {
      code: "test.concurrent.only('case', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "test.concurrent('case', () => {});" }] }],
    },
    {
      code: "describe.concurrent.only('suite', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "describe.concurrent('suite', () => {});" }] }],
    },
    {
      code: "it.concurrent.only('runs', () => {});",
      errors: [{ messageId: 'focused', suggestions: [{ messageId: 'removeOnly', output: "it.concurrent('runs', () => {});" }] }],
    },
    {
      code: "fit('runs', () => {});",
      errors: [{ messageId: 'focusedCall', suggestions: [{ messageId: 'useBase', output: "it('runs', () => {});" }] }],
    },
    {
      code: "fdescribe('suite', () => {});",
      errors: [{ messageId: 'focusedCall', suggestions: [{ messageId: 'useBase', output: "describe('suite', () => {});" }] }],
    },
    {
      code: "ddescribe('suite', () => {});",
      errors: [{ messageId: 'focusedCall', suggestions: [{ messageId: 'useBase', output: "describe('suite', () => {});" }] }],
    },
  ],
});
