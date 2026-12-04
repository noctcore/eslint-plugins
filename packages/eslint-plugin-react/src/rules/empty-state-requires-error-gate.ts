import { forEachDescendant, type VisitorKeys } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'empty-state-requires-error-gate';

export interface EmptyStateRequiresErrorGateOptions {
  readonly errorFlags?: readonly string[];
}

type RuleOptions = [EmptyStateRequiresErrorGateOptions];
type MessageIds = 'emptyWithoutErrorGate';

/*
 * A list hook derives `isEmpty` from its query: `!isLoading && items.length === 0`.
 * When the first load fails, the query is no longer loading and has no data, so the
 * list is "empty" and the screen says "Nothing here" instead of "Could not load".
 * The user reads a failed request as an empty account. The fix is one more term,
 * the error flag or a `data !== undefined` check, in the same expression.
 *
 * The rule is syntactic and local. It looks at the initializer of a variable or
 * object property named `isEmpty`, and at a status ternary whose branch is the
 * string `'empty'`. When that expression reads a loading flag (`isLoading`,
 * `isPending`) and none of an error flag, the string `'error'` or a comparison of
 * `data` with `undefined` or `null`, it reports. An `isEmpty` with no loading flag
 * is a plain emptiness check and is left alone. A gate computed in another
 * variable is out of reach: put the term in the same expression.
 */
const LOADING_FLAGS: ReadonlySet<string> = new Set(['isLoading', 'isPending']);

const DEFAULT_ERROR_FLAGS: readonly string[] = [
  'isError',
  'error',
  'hasError',
  'isLoadError',
  'hasLoadError',
  'loadError',
  'isFetchError',
];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    errorFlags: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        'Extra identifier names that count as an error gate, added to the defaults (`isError`, `error`, `hasError`, `isLoadError`, `hasLoadError`, `loadError`, `isFetchError`).',
    },
  },
};

interface Facts {
  loading: boolean;
  gated: boolean;
}

function isNullish(node: TSESTree.Node): boolean {
  return (
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined') ||
    (node.type === AST_NODE_TYPES.Literal && node.value === null && node.raw === 'null')
  );
}

/** The last name of `data`, `query.data` or `query.data!`: what a data check compares. */
function dataName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.TSNonNullExpression) {
    return dataName(node.expression);
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name;
  }
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.property.type === AST_NODE_TYPES.Identifier
  ) {
    return node.property.name;
  }
  return null;
}

function isDataCheck(node: TSESTree.BinaryExpression): boolean {
  if (!['===', '!==', '==', '!='].includes(node.operator)) {
    return false;
  }
  const [value, other] = isNullish(node.right) ? [node.left, node.right] : [node.right, node.left];
  return isNullish(other) && dataName(value) === 'data';
}

function readFacts(root: TSESTree.Node, keys: VisitorKeys, errorFlags: ReadonlySet<string>): Facts {
  const facts: Facts = { loading: false, gated: false };
  forEachDescendant(root, keys, (node) => {
    if (node.type === AST_NODE_TYPES.Identifier) {
      if (LOADING_FLAGS.has(node.name)) {
        facts.loading = true;
      }
      if (errorFlags.has(node.name)) {
        facts.gated = true;
      }
    } else if (node.type === AST_NODE_TYPES.Literal && node.value === 'error') {
      facts.gated = true;
    } else if (node.type === AST_NODE_TYPES.BinaryExpression && isDataCheck(node)) {
      facts.gated = true;
    }
  });
  return facts;
}

function isStringLiteral(node: TSESTree.Node, value: string): boolean {
  return node.type === AST_NODE_TYPES.Literal && node.value === value;
}

function propertyKeyName(node: TSESTree.Property): string | null {
  if (node.computed) {
    return null;
  }
  if (node.key.type === AST_NODE_TYPES.Identifier) {
    return node.key.name;
  }
  return node.key.type === AST_NODE_TYPES.Literal && typeof node.key.value === 'string'
    ? node.key.value
    : null;
}

/** The outermost conditional of a chain of nested ternaries that `node` belongs to. */
function outermostConditional(node: TSESTree.ConditionalExpression): TSESTree.ConditionalExpression {
  let current = node;
  while (current.parent.type === AST_NODE_TYPES.ConditionalExpression) {
    current = current.parent;
  }
  return current;
}

export const emptyStateRequiresErrorGateRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require an `isEmpty` (or `\'empty\'` status) derived from `isLoading` or `isPending` to also read an error flag or `data !== undefined`, so a failed first load cannot render as an empty list.',
    },
    schema: [optionSchema],
    messages: {
      emptyWithoutErrorGate:
        '`{{name}}` is derived from a loading flag with no error gate. When the first load fails the query is neither loading nor holding data, so a failed request renders as an empty list. Add the error flag (`!isError`) or `data !== undefined` to the same expression.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const errorFlags = new Set([...DEFAULT_ERROR_FLAGS, ...(options.errorFlags ?? [])]);
    const keys = context.sourceCode.visitorKeys;
    const reported = new WeakSet<TSESTree.Node>();

    function check(expression: TSESTree.Node, at: TSESTree.Node, name: string): void {
      if (reported.has(at)) {
        return;
      }
      const facts = readFacts(expression, keys, errorFlags);
      if (facts.loading && !facts.gated) {
        reported.add(at);
        context.report({ node: at, messageId: 'emptyWithoutErrorGate', data: { name } });
      }
    }

    return {
      VariableDeclarator(node): void {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          node.id.name === 'isEmpty' &&
          node.init !== null
        ) {
          check(node.init, node.id, 'isEmpty');
        }
      },
      Property(node): void {
        if (
          node.parent.type === AST_NODE_TYPES.ObjectExpression &&
          propertyKeyName(node) === 'isEmpty'
        ) {
          check(node.value, node.key, 'isEmpty');
        }
      },
      ConditionalExpression(node): void {
        if (isStringLiteral(node.consequent, 'empty') || isStringLiteral(node.alternate, 'empty')) {
          const outer = outermostConditional(node);
          check(outer, outer, "'empty'");
        }
      },
    };
  },
});
