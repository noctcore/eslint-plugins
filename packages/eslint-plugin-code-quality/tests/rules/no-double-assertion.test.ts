import { ruleTester } from '@noctcore/eslint-test-utils';

import { noDoubleAssertionRule } from '../../src/rules/no-double-assertion';

ruleTester.run('no-double-assertion', noDoubleAssertionRule, {
  valid: [
    { code: 'const a = value as Foo;' },
    { code: 'const a = value as unknown;' },
    { code: 'const a = <Foo>value;', filename: 'src/angle.ts' },
    // A single hop through a concrete type is checked by the compiler.
    { code: 'const a = value as Base as Derived;' },
    { code: 'const a = (value as const);' },
    // The outer target is itself an escape type: nothing to hide.
    { code: 'const a = value as unknown as unknown;' },
    { code: 'const a = value as unknown as any;' },
    { code: 'const a = value as unknown as never;' },
    // Test files are exempt by default (typed-mock-over-double-cast covers mocks there).
    { code: 'const a = value as unknown as Foo;', filename: 'src/foo.test.ts' },
    { code: 'const a = value as unknown as Foo;', filename: 'src/foo.spec.tsx' },
    { code: 'const a = value as unknown as Foo;', filename: 'src/__tests__/helper.ts' },
    // Wider default exemptions: mock folders, test folders, setup files, stories.
    ...[
      'src/__mocks__/api.ts',
      'test/helpers/mocks.ts',
      'tests/setup.ts',
      'vitest.setup.ts',
      'jest.setup.js',
      'src/a.stories.tsx',
      'src/testing/fakes.ts',
    ].map((filename) => ({ code: 'const a = value as unknown as Foo;', filename })),
    // An object of mocks is typed-mock-over-double-cast's, wherever it lives.
    { code: 'export const m = { a: vi.fn() } as unknown as S;', filename: 'src/helpers.ts' },
    { code: 'export const m = <S>{ a: jest.fn() };', filename: 'src/angle.ts' },
    {
      code: 'const send = vi.fn(); export const m = { send } as unknown as S;',
      filename: 'src/helpers.ts',
    },
    {
      code: 'export const m = { a: vi.fn() } as unknown as S;',
      filename: 'src/helpers.ts',
      options: [{ allowIn: ['**/nothing/**'] }],
    },
    { code: 'export const m = { a: mock() } as unknown as S;', filename: 'src/helpers.ts', options: [{ mockFactories: ['mock'] }] },
    // allowIn replaces the defaults.
    {
      code: 'const a = value as unknown as Foo;',
      filename: 'src/database/client.ts',
      options: [{ allowIn: ['**/database/**'] }],
    },
  ],
  invalid: [
    {
      code: 'const a = value as unknown as Foo;',
      errors: [{ messageId: 'doubleAssertion', data: { target: 'Foo' } }],
    },
    {
      code: 'const a = value as any as Foo;',
      errors: [{ messageId: 'doubleAssertion' }],
    },
    {
      code: 'const a = <Foo><unknown>value;',
      filename: 'src/angle.ts',
      errors: [{ messageId: 'doubleAssertion' }],
    },
    {
      code: 'const a = <Foo>(value as unknown);',
      filename: 'src/angle.ts',
      errors: [{ messageId: 'doubleAssertion' }],
    },
    {
      code: 'const a = (value as unknown) as Foo;',
      errors: [{ messageId: 'doubleAssertion' }],
    },
    {
      code: 'const a = <Foo>(<unknown>value);',
      filename: 'src/angle.ts',
      errors: [{ messageId: 'doubleAssertion' }],
    },
    // Reported once for the whole chain, on the outer assertion.
    {
      code: 'const a = value as unknown as Foo;',
      errors: [{ messageId: 'doubleAssertion', line: 1, column: 11 }],
    },
    // An overriding allowIn no longer exempts tests.
    {
      code: 'const a = value as unknown as Foo;',
      filename: 'src/foo.test.ts',
      options: [{ allowIn: ['**/database/**'] }],
      errors: [{ messageId: 'doubleAssertion' }],
    },
    {
      code: 'const a = value as unknown as Foo;',
      filename: 'src/service.ts',
      options: [{ allowIn: ['**/database/**'] }],
      errors: [{ messageId: 'doubleAssertion' }],
    },
    // With no mock factories, an object of mocks is reported here too.
    {
      code: 'const a = { get: jest.fn() } as unknown as Service;',
      options: [{ mockFactories: [] }],
      errors: [{ messageId: 'doubleAssertion' }],
    },
    // A non-mock object, and a mock outside an object literal, are reported.
    { code: 'const a = { get: () => 1 } as unknown as Service;', errors: [{ messageId: 'doubleAssertion' }] },
    { code: 'const a = vi.fn() as unknown as Service;', errors: [{ messageId: 'doubleAssertion' }] },
    // `!` and `satisfies` between the hops do not hide the chain.
    { code: 'const a = (v as unknown)! as string;', errors: [{ messageId: 'doubleAssertion' }] },
    { code: 'const a = v as unknown satisfies unknown as string;', errors: [{ messageId: 'doubleAssertion' }] },
    { code: 'const a = (v as any)!! as string;', errors: [{ messageId: 'doubleAssertion' }] },
    // `never` is an escape type like `unknown`.
    { code: 'const a = v as never as string;', errors: [{ messageId: 'doubleAssertion' }] },
    // A wrapped mock object is not typed-mock's shape, so it is reported here.
    {
      code: 'const a = ({ a: vi.fn() } as unknown)! as S;',
      errors: [{ messageId: 'doubleAssertion' }],
    },
  ],
});
