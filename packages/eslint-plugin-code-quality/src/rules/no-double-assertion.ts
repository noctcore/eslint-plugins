import { fileMatchesAnyGlob, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { createMockObjectDetector } from '../utils/mockObject';

const RULE_NAME = 'no-double-assertion';

export interface NoDoubleAssertionOptions {
  /** Globs of files the rule skips. Replaces the default test-file globs when set. */
  readonly allowIn?: readonly string[];
  /** Callees that create a mock function. An object literal holding one, double-cast, is left to `typed-mock-over-double-cast`. Empty reports those here too. */
  readonly mockFactories?: readonly string[];
}

type RuleOptions = [NoDoubleAssertionOptions];
type MessageIds = 'doubleAssertion';

/*
 * `x as unknown as T` tells the checker to stop: `unknown` (or `any`, `never`)
 * accepts anything, and `T` then accepts it, so the two hops hide a real
 * mismatch that a single `as T` would have rejected. A `!` or `satisfies`
 * between the two hops does not hide the chain.
 *
 * Test code is exempt by default (test files, mock folders, setup files,
 * stories): a double-cast test double is `typed-mock-over-double-cast`'s job.
 * Whatever `allowIn` says, an object literal that holds a mock-factory call
 * (`jest.fn`, `vi.fn`, or `mockFactories`) is left to that rule, which reports
 * the same shape through the same detector, so the two never report one node.
 */
const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/*.{spec,test}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/{test,tests,testing}/**',
  '**/*.stories.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/*.setup.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/{vitest,jest}.setup.*',
];
const DEFAULT_MOCK_FACTORIES: readonly string[] = ['jest.fn', 'vi.fn'];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowIn: { type: 'array', items: { type: 'string' }, uniqueItems: true },
    mockFactories: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
  },
};

type Assertion = TSESTree.TSAsExpression | TSESTree.TSTypeAssertion;

function isAssertion(node: TSESTree.Node): node is Assertion {
  return node.type === AST_NODE_TYPES.TSAsExpression || node.type === AST_NODE_TYPES.TSTypeAssertion;
}

/** `unknown`, `any` and `never`: the types a value passes through to dodge the checker. */
function isEscapeType(node: TSESTree.TypeNode): boolean {
  return (
    node.type === AST_NODE_TYPES.TSUnknownKeyword ||
    node.type === AST_NODE_TYPES.TSAnyKeyword ||
    node.type === AST_NODE_TYPES.TSNeverKeyword
  );
}

/** The expression under any `!` and `satisfies` wrappers. */
function unwrapNonNullAndSatisfies(node: TSESTree.Expression): TSESTree.Expression {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    current = current.expression;
  }
  return current;
}

export const noDoubleAssertionRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow `x as unknown as T` (and `as any as T`, `as never as T`, `<T><unknown>x`) outside test code: the double assertion switches type checking off for that value.',
    },
    schema: [optionSchema],
    messages: {
      doubleAssertion:
        'This value is asserted through `unknown`, `any` or `never` to `{{target}}`, which switches type checking off for it. Narrow it with a type guard, fix the type at its source, or parse it, and keep a single `as` only where the compiler accepts it.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const allowIn = resolveAllowIn(options, [], DEFAULT_ALLOW_IN);
    if (fileMatchesAnyGlob(context.filename, allowIn, context.cwd)) {
      return {};
    }

    const mockFactories = new Set(options.mockFactories ?? DEFAULT_MOCK_FACTORIES);
    const holdsMockObject = createMockObjectDetector(context, mockFactories);

    function check(node: Assertion): void {
      const inner = unwrapNonNullAndSatisfies(node.expression);
      if (isEscapeType(node.typeAnnotation) || !isAssertion(inner) || !isEscapeType(inner.typeAnnotation)) {
        return;
      }
      if (
        node.expression === inner &&
        inner.expression.type === AST_NODE_TYPES.ObjectExpression &&
        holdsMockObject(inner.expression)
      ) {
        return;
      }
      context.report({
        node,
        messageId: 'doubleAssertion',
        data: { target: context.sourceCode.getText(node.typeAnnotation) },
      });
    }

    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});
