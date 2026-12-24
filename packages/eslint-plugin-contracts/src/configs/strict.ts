import { recommended } from './recommended';

/**
 * Rule id → severity for the `strict` preset: everything in `recommended`, plus
 * the house rules below. A house rule holds in a codebase that follows the same
 * conventions and reports widely in one that does not, so it is one spread away
 * instead of on by default.
 *
 * `zod-schema-naming` wants PascalCase `FooSchema` where many codebases write `fooSchema`, and
 * `wire-message-naming` derives the discriminant from the const name. `money-must-be-decimal`
 * fits a project that keeps money in a Decimal type: one file cannot tell an amount in whole
 * cents from a decimal amount. `require-error-cause` fits a project where every error thrown in
 * a `catch` carries the caught one, a restated failure included. `schema-enum-field-consistency`
 * fits a project where one field name means one thing across the schemas of a module.
 *
 * Every rule is `error` or `off`, never `warn`, as in `recommended`.
 */
export const strict = {
  ...recommended,
  'noctcore-contracts/money-must-be-decimal': 'error',
  'noctcore-contracts/require-error-cause': 'error',
  'noctcore-contracts/schema-enum-field-consistency': 'error',
  'noctcore-contracts/wire-message-naming': 'error',
  'noctcore-contracts/zod-schema-naming': 'error',
} as const;
