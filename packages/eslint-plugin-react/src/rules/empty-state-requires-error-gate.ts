import {
  forEachDescendant,
  unwrapTypeWrappers,
  walkSome,
  type VisitorKeys,
} from '@noctcore/eslint-utils';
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
 * object property named `isEmpty`, and at a status ternary with an `'empty'` branch
 * (`'empty' as const` included). When that expression reads a loading flag
 * (`isLoading`, `isPending`) it must also be gated, and the gate has to sit where it
 * works: in an `&&` chain a conjunct that rules failure out (`!isError`,
 * `!(isLoading || isError)`, `data !== undefined`, a bare `data`, `status !== 'error'`),
 * in a ternary chain a test that catches failure (`isError`, `status === 'error'`,
 * `data === undefined`) before the `'empty'` branch is reached. An error flag inside
 * an `||`, or buried in a callback, does not gate. A renamed destructure
 * (`const { isError: failed } = ...`) counts under its local name. An `isEmpty` with no
 * loading flag is a plain emptiness check and is left alone. Class fields and plain
 * assignments are not checked, and a gate held in another variable is out of reach.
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

function isNullish(node: TSESTree.Node): boolean {
  return (
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined') ||
    (node.type === AST_NODE_TYPES.Literal && node.value === null && node.raw === 'null')
  );
}

/** The last name of `data`, `query.data` or `query.data!`: what a flag or data check reads. */
function lastName(node: TSESTree.Node): string | null {
  const inner = unwrapTypeWrappers(node);
  if (inner.type === AST_NODE_TYPES.Identifier) {
    return inner.name;
  }
  if (
    inner.type === AST_NODE_TYPES.MemberExpression &&
    !inner.computed &&
    inner.property.type === AST_NODE_TYPES.Identifier
  ) {
    return inner.property.name;
  }
  return null;
}

function isErrorString(node: TSESTree.Node): boolean {
  return node.type === AST_NODE_TYPES.Literal && node.value === 'error';
}

/** The names the gate reads: error flags and data, with renamed destructures resolved. */
interface Names {
  readonly errors: ReadonlySet<string>;
  readonly data: ReadonlySet<string>;
}

type Comparison = { readonly value: TSESTree.Node; readonly other: TSESTree.Node };

function comparison(node: TSESTree.BinaryExpression, operators: readonly string[]): Comparison | null {
  if (!operators.includes(node.operator)) {
    return null;
  }
  return isNullish(node.right) || isErrorString(node.right)
    ? { value: node.left, other: node.right }
    : { value: node.right, other: node.left };
}

/** `data !== undefined`, `status !== 'error'`: true only when the load did not fail. */
function isPositiveCheck(node: TSESTree.BinaryExpression, names: Names, operators: readonly string[]): boolean {
  const pair = comparison(node, operators);
  if (pair === null) {
    return false;
  }
  if (isErrorString(pair.other)) {
    return true;
  }
  const name = lastName(pair.value);
  return isNullish(pair.other) && name !== null && names.data.has(name);
}

/**
 * True when the expression is true on a failed load: an error flag, `status === 'error'`,
 * data missing (`data === undefined`, `!data`), or an `||` with one such side.
 */
function coversFailure(node: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(node);
  const name = lastName(inner);
  if (name !== null) {
    return names.errors.has(name);
  }
  if (inner.type === AST_NODE_TYPES.BinaryExpression) {
    return isPositiveCheck(inner, names, ['===', '==']);
  }
  if (inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    const argument = lastName(inner.argument);
    return argument !== null && names.data.has(argument);
  }
  return inner.type === AST_NODE_TYPES.LogicalExpression && inner.operator === '||'
    ? coversFailure(inner.left, names) || coversFailure(inner.right, names)
    : false;
}

/**
 * True when the expression can only be true if the load did not fail: `!isError`, `!(a || isError)`,
 * `data !== undefined`, a bare `data`, `status !== 'error'`, in an `&&` chain or both sides of an `||`.
 */
function excludesFailure(node: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(node);
  if (inner.type === AST_NODE_TYPES.LogicalExpression) {
    return inner.operator === '&&'
      ? excludesFailure(inner.left, names) || excludesFailure(inner.right, names)
      : excludesFailure(inner.left, names) && excludesFailure(inner.right, names);
  }
  if (inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    return coversFailure(inner.argument, names);
  }
  if (inner.type === AST_NODE_TYPES.BinaryExpression) {
    return isPositiveCheck(inner, names, ['!==', '!=']);
  }
  const name = lastName(inner);
  return name !== null && names.data.has(name);
}

function readsLoadingFlag(root: TSESTree.Node, keys: VisitorKeys): boolean {
  return walkSome(
    root,
    keys,
    (node) => node.type === AST_NODE_TYPES.Identifier && LOADING_FLAGS.has(node.name),
  );
}

/** True when `node` is the string `'empty'`, with or without `as const` or `satisfies`. */
function isEmptyString(node: TSESTree.Node): boolean {
  const inner = unwrapTypeWrappers(node);
  return inner.type === AST_NODE_TYPES.Literal && inner.value === 'empty';
}

/**
 * True when reaching the `'empty'` branch of `conditional` (and the conditionals around it) rules out
 * a failed load: on an alternate path every test above is false, so a test covering failure must be
 * among them; on a consequent path the test must exclude failure.
 */
function branchIsGated(conditional: TSESTree.ConditionalExpression, names: Names): boolean {
  let child: TSESTree.Node = conditional;
  let parent: TSESTree.Node | undefined = conditional;
  let viaEmpty = true;
  while (parent !== undefined && parent.type === AST_NODE_TYPES.ConditionalExpression) {
    const onAlternate = viaEmpty ? isEmptyString(parent.alternate) : parent.alternate === child;
    const onConsequent = viaEmpty ? isEmptyString(parent.consequent) : parent.consequent === child;
    if (onAlternate && coversFailure(parent.test, names)) {
      return true;
    }
    if (onConsequent && excludesFailure(parent.test, names)) {
      return true;
    }
    viaEmpty = false;
    child = parent;
    parent = parent.parent;
  }
  return false;
}

/** Local names bound to error flags or data by a destructure (`const { isError: failed } = ...`). */
function collectNames(program: TSESTree.Program, keys: VisitorKeys, errorFlags: readonly string[]): Names {
  const errors = new Set(errorFlags);
  const data = new Set(['data']);
  forEachDescendant(program, keys, (node) => {
    if (node.type !== AST_NODE_TYPES.ObjectPattern) {
      return;
    }
    for (const property of node.properties) {
      if (property.type !== AST_NODE_TYPES.Property || property.computed) {
        continue;
      }
      const key = property.key.type === AST_NODE_TYPES.Identifier ? property.key.name : null;
      const value =
        property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
      if (key === null || value.type !== AST_NODE_TYPES.Identifier) {
        continue;
      }
      if (errorFlags.includes(key)) {
        errors.add(value.name);
      } else if (key === 'data') {
        data.add(value.name);
      }
    }
  });
  return { errors, data };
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

/** An `isEmpty` initializer is gated when it excludes failure, or (as a ternary) tests for it. */
function initializerIsGated(expression: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(expression);
  if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      coversFailure(inner.test, names) ||
      excludesFailure(inner.test, names) ||
      initializerIsGated(inner.consequent, names) ||
      initializerIsGated(inner.alternate, names)
    );
  }
  return excludesFailure(inner, names);
}

export const emptyStateRequiresErrorGateRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require an `isEmpty` (or `\'empty\'` status) derived from `isLoading` or `isPending` to be gated on a negated error flag or `data !== undefined` (or to test for the error first in a status chain), so a failed first load cannot render as an empty list.',
    },
    schema: [optionSchema],
    messages: {
      emptyWithoutErrorGate:
        '`{{name}}` is derived from a loading flag with no error gate. When the first load fails the query is neither loading nor holding data, so a failed request renders as an empty list. Add the error flag (`!isError`) or `data !== undefined` to the same expression.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const errorFlags = [...DEFAULT_ERROR_FLAGS, ...(options.errorFlags ?? [])];
    const keys = context.sourceCode.visitorKeys;
    const names = collectNames(context.sourceCode.ast, keys, errorFlags);
    const reported = new WeakSet<TSESTree.Node>();

    function report(at: TSESTree.Node, name: string): void {
      if (!reported.has(at)) {
        reported.add(at);
        context.report({ node: at, messageId: 'emptyWithoutErrorGate', data: { name } });
      }
    }

    return {
      VariableDeclarator(node): void {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          node.id.name === 'isEmpty' &&
          node.init !== null &&
          readsLoadingFlag(node.init, keys) &&
          !initializerIsGated(node.init, names)
        ) {
          report(node.id, 'isEmpty');
        }
      },
      Property(node): void {
        if (
          node.parent.type === AST_NODE_TYPES.ObjectExpression &&
          propertyKeyName(node) === 'isEmpty' &&
          readsLoadingFlag(node.value, keys) &&
          !initializerIsGated(node.value, names)
        ) {
          report(node.key, 'isEmpty');
        }
      },
      ConditionalExpression(node): void {
        if (!isEmptyString(node.consequent) && !isEmptyString(node.alternate)) {
          return;
        }
        const outer = outermostConditional(node);
        if (readsLoadingFlag(outer, keys) && !branchIsGated(node, names)) {
          report(outer, "'empty'");
        }
      },
    };
  },
});
