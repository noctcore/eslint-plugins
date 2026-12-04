import { fileMatchesAnyGlob, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'no-double-assertion';

export interface NoDoubleAssertionOptions {
  /** Globs of files the rule skips. Replaces the default test-file globs when set. */
  readonly allowIn?: readonly string[];
}

type RuleOptions = [NoDoubleAssertionOptions];
type MessageIds = 'doubleAssertion';

/*
 * `x as unknown as T` tells the checker to stop: `unknown` (or `any`) accepts
 * anything, and `T` then accepts `unknown`, so the two hops hide a real
 * mismatch that a single `as T` would have rejected. Test files are exempt by
 * default: a double-cast test double is `typed-mock-over-double-cast`'s job
 * there, and listing the same node under both rules would report it twice. A
 * project that replaces `allowIn` and also enables that rule owns the overlap.
 */
const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/*.{spec,test}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/__tests__/**',
];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowIn: { type: 'array', items: { type: 'string' }, uniqueItems: true },
  },
};

type Assertion = TSESTree.TSAsExpression | TSESTree.TSTypeAssertion;

function isAssertion(node: TSESTree.Node): node is Assertion {
  return node.type === AST_NODE_TYPES.TSAsExpression || node.type === AST_NODE_TYPES.TSTypeAssertion;
}

/** `unknown` and `any`: the types a value passes through to dodge the checker. */
function isEscapeType(node: TSESTree.TypeNode): boolean {
  return node.type === AST_NODE_TYPES.TSUnknownKeyword || node.type === AST_NODE_TYPES.TSAnyKeyword;
}

export const noDoubleAssertionRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow `x as unknown as T` (and `as any as T`, `<T><unknown>x`) outside test files: the double assertion switches type checking off for that value.',
    },
    schema: [optionSchema],
    messages: {
      doubleAssertion:
        'This value is asserted through `unknown` or `any` to `{{target}}`, which switches type checking off for it. Narrow it with a type guard, fix the type at its source, or parse it, and keep a single `as` only where the compiler accepts it.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const allowIn = resolveAllowIn(options, [], DEFAULT_ALLOW_IN);
    if (fileMatchesAnyGlob(context.filename, allowIn, context.cwd)) {
      return {};
    }

    function check(node: Assertion): void {
      const inner = node.expression;
      if (isEscapeType(node.typeAnnotation) || !isAssertion(inner) || !isEscapeType(inner.typeAnnotation)) {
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
