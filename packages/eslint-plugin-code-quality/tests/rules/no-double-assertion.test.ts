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
    // Test files are exempt by default (typed-mock-over-double-cast covers mocks there).
    { code: 'const a = value as unknown as Foo;', filename: 'src/foo.test.ts' },
    { code: 'const a = value as unknown as Foo;', filename: 'src/foo.spec.tsx' },
    { code: 'const a = value as unknown as Foo;', filename: 'src/__tests__/helper.ts' },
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
    {
      code: 'const a = { get: jest.fn() } as unknown as Service;',
      errors: [{ messageId: 'doubleAssertion' }],
    },
  ],
});
