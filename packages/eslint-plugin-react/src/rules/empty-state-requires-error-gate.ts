import {
  forEachDescendant,
  isFunctionNode,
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
 * (`'empty' as const` included). `!!x`, `Boolean(x)` and a `useMemo`/`useCallback`
 * callback with an expression body or a single `return` are unwrapped first. When the
 * expression reads a loading flag (`isLoading`, `isPending`) it must also be gated, and
 * the gate has to sit where it works. Two directions:
 *
 * - Rules failure out, in an `&&` chain (or on both sides of an `||`): `!isError`,
 *   `error == null`, `isError === false`, `!(isLoading || isError)`, `isSuccess`,
 *   `status === 'success'`, `status !== 'error'`, `data !== undefined`,
 *   `typeof data !== 'undefined'`, a bare `data`, `Boolean(data)`, `Array.isArray(data)`,
 *   or an optional chain on data compared with a literal (`data?.length === 0`).
 * - Catches failure, in a ternary chain before the `'empty'` branch, or in an
 *   `if (...) return` ahead of the declaration in the same function: `isError`,
 *   `status === 'error'`, `data === undefined`, `error != null`.
 *
 * An error flag inside an `||`, or buried in a callback, does not gate. `'error'` is
 * only compared against a status (`status`, `query.status`, a renamed destructure of
 * it, or a name in `errorFlags`), and `x.data` only counts when `x` is bound from a hook call
 * (`const q = useQuery(...)`); a bare `data` always counts. An early-return guard reads
 * `x.error` only for such a query result, a bare flag always. A renamed destructure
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

/** The names the gate reads, with renamed destructures resolved. */
interface Names {
  readonly errors: ReadonlySet<string>;
  readonly data: ReadonlySet<string>;
  readonly statuses: ReadonlySet<string>;
  /** Names bound from a hook call (`const query = useQuery(...)`): query results. */
  readonly queryResults: ReadonlySet<string>;
  /** Member flags (`x.error`) count only when `x` is a query result: used for early-return guards. */
  readonly strictMembers?: boolean;
}

function isNullish(node: TSESTree.Node): boolean {
  return (
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined') ||
    (node.type === AST_NODE_TYPES.Literal && node.value === null && node.raw === 'null')
  );
}

function isLiteralLike(node: TSESTree.Node): boolean {
  return node.type === AST_NODE_TYPES.Literal || isNullish(node);
}

/** The last name of `isError`, `query.isError` or `query.data!`. */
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

/** `data` (or a renamed `data`), or `<result>.data` where the result is bound from a hook call. */
function isDataRef(node: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(node);
  if (inner.type === AST_NODE_TYPES.Identifier) {
    return names.data.has(inner.name);
  }
  if (
    inner.type === AST_NODE_TYPES.MemberExpression &&
    !inner.computed &&
    inner.property.type === AST_NODE_TYPES.Identifier &&
    inner.property.name === 'data'
  ) {
    const object = unwrapTypeWrappers(inner.object);
    return object.type !== AST_NODE_TYPES.Identifier || names.queryResults.has(object.name);
  }
  return false;
}

function isErrorRef(node: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(node);
  const name = lastName(inner);
  if (name === null || !names.errors.has(name)) {
    return false;
  }
  if (names.strictMembers === true && inner.type === AST_NODE_TYPES.MemberExpression) {
    const object = unwrapTypeWrappers(inner.object);
    return object.type !== AST_NODE_TYPES.Identifier || names.queryResults.has(object.name);
  }
  return true;
}

function isStatusRef(node: TSESTree.Node, names: Names): boolean {
  const name = lastName(node);
  return name !== null && (name === 'status' || names.statuses.has(name) || names.errors.has(name));
}

/** An optional chain whose root is the query's data: `data?.length`, `query.data?.items.length`. */
function isChainOnData(node: TSESTree.Node, names: Names): boolean {
  if (node.type !== AST_NODE_TYPES.ChainExpression) {
    return false;
  }
  let current: TSESTree.Node = node.expression;
  for (;;) {
    if (isDataRef(current, names)) {
      return true;
    }
    if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = current.object;
    } else if (current.type === AST_NODE_TYPES.CallExpression) {
      current = current.callee;
    } else if (current.type === AST_NODE_TYPES.TSNonNullExpression) {
      current = current.expression;
    } else {
      return false;
    }
  }
}

function isStringLiteral(node: TSESTree.Node, value: string): boolean {
  return node.type === AST_NODE_TYPES.Literal && node.value === value;
}

/** The argument of `Boolean(x)`, else null. */
function booleanArgument(node: TSESTree.Node): TSESTree.Node | null {
  const [argument] = node.type === AST_NODE_TYPES.CallExpression ? node.arguments : [];
  return node.type === AST_NODE_TYPES.CallExpression &&
    node.arguments.length === 1 &&
    node.callee.type === AST_NODE_TYPES.Identifier &&
    node.callee.name === 'Boolean' &&
    argument !== undefined
    ? argument
    : null;
}

/** What a comparison tells: true only on a good load (`success`), or true on a failed one (`failure`). */
function classifyComparison(node: TSESTree.BinaryExpression, names: Names): 'success' | 'failure' | null {
  const equal = node.operator === '===' || node.operator === '==';
  if (!equal && node.operator !== '!==' && node.operator !== '!=') {
    return null;
  }
  const swap = isLiteralLike(node.left) && !isLiteralLike(node.right);
  const literal = swap ? node.left : node.right;
  const value = swap ? node.right : node.left;
  if (!isLiteralLike(literal) || isLiteralLike(value)) {
    return null;
  }
  if (isStringLiteral(literal, 'error') && isStatusRef(value, names)) {
    return equal ? 'failure' : 'success';
  }
  if (isStringLiteral(literal, 'success') && isStatusRef(value, names)) {
    return equal ? 'success' : null;
  }
  if (isNullish(literal)) {
    if (isDataRef(value, names)) {
      return equal ? 'failure' : 'success';
    }
    if (isErrorRef(value, names)) {
      return equal ? 'success' : 'failure';
    }
    return null;
  }
  const literalValue = literal.type === AST_NODE_TYPES.Literal ? literal.value : undefined;
  if (typeof literalValue === 'boolean' && isErrorRef(value, names)) {
    return equal === literalValue ? 'failure' : 'success';
  }
  const inner = unwrapTypeWrappers(value);
  if (
    isStringLiteral(literal, 'undefined') &&
    inner.type === AST_NODE_TYPES.UnaryExpression &&
    inner.operator === 'typeof' &&
    isDataRef(inner.argument, names)
  ) {
    return equal ? 'failure' : 'success';
  }
  if (equal && isChainOnData(inner, names)) {
    return 'success';
  }
  return null;
}

/** True when the expression is true on a failed load. */
function coversFailure(node: TSESTree.Node, names: Names): boolean {
  const inner = unwrapTypeWrappers(node);
  if (inner.type === AST_NODE_TYPES.Identifier || inner.type === AST_NODE_TYPES.MemberExpression) {
    return isErrorRef(inner, names);
  }
  if (inner.type === AST_NODE_TYPES.BinaryExpression) {
    return classifyComparison(inner, names) === 'failure';
  }
  if (inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    return excludesFailure(inner.argument, names);
  }
  const covered = booleanArgument(inner);
  if (covered !== null) {
    return coversFailure(covered, names);
  }
  if (inner.type === AST_NODE_TYPES.LogicalExpression) {
    return inner.operator === '||'
      ? coversFailure(inner.left, names) || coversFailure(inner.right, names)
      : coversFailure(inner.left, names) && coversFailure(inner.right, names);
  }
  return false;
}

/** True when the expression can only be true if the load did not fail. */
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
    return classifyComparison(inner, names) === 'success';
  }
  const excluded = booleanArgument(inner);
  if (excluded !== null) {
    return excludesFailure(excluded, names);
  }
  if (
    inner.type === AST_NODE_TYPES.CallExpression &&
    inner.arguments.length === 1 &&
    inner.callee.type === AST_NODE_TYPES.MemberExpression &&
    !inner.callee.computed &&
    inner.callee.object.type === AST_NODE_TYPES.Identifier &&
    inner.callee.object.name === 'Array' &&
    inner.callee.property.type === AST_NODE_TYPES.Identifier &&
    inner.callee.property.name === 'isArray'
  ) {
    return isDataRef(inner.arguments[0] as TSESTree.Node, names);
  }
  return isDataRef(inner, names) || lastName(inner) === 'isSuccess';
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

/** The single expression a `useMemo` or `useCallback` callback returns, or null. */
function callbackResult(call: TSESTree.CallExpression): TSESTree.Node | null {
  const callee = call.callee;
  const hook =
    callee.type === AST_NODE_TYPES.Identifier
      ? callee.name
      : callee.type === AST_NODE_TYPES.MemberExpression && callee.property.type === AST_NODE_TYPES.Identifier
        ? callee.property.name
        : null;
  const [callback] = call.arguments;
  if (
    (hook !== 'useMemo' && hook !== 'useCallback') ||
    callback === undefined ||
    callback.type !== AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return null;
  }
  if (callback.body.type !== AST_NODE_TYPES.BlockStatement) {
    return callback.body;
  }
  const [only] = callback.body.body;
  return callback.body.body.length === 1 &&
    only?.type === AST_NODE_TYPES.ReturnStatement &&
    only.argument !== null
    ? only.argument
    : null;
}

/** `x` for `!!x`, else null. */
function doubleNegated(node: TSESTree.Node): TSESTree.Node | null {
  if (node.type !== AST_NODE_TYPES.UnaryExpression || node.operator !== '!') {
    return null;
  }
  const inner = unwrapTypeWrappers(node.argument);
  return inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!' ? inner.argument : null;
}

/** Strips `!!x`, `Boolean(x)`, type wrappers and a `useMemo` callback around the value. */
function peel(node: TSESTree.Node): TSESTree.Node {
  let current = unwrapTypeWrappers(node);
  for (;;) {
    const negated = doubleNegated(current);
    if (negated !== null) {
      current = unwrapTypeWrappers(negated);
    } else if (booleanArgument(current) !== null) {
      current = unwrapTypeWrappers(booleanArgument(current) ?? current);
    } else if (current.type === AST_NODE_TYPES.CallExpression) {
      const result = callbackResult(current);
      if (result === null) {
        return current;
      }
      current = unwrapTypeWrappers(result);
    } else {
      return current;
    }
  }
}

/** `false`, `null` and `undefined` can never read as empty. */
function isNeverTrue(node: TSESTree.Node): boolean {
  return (
    (node.type === AST_NODE_TYPES.Literal && (node.value === false || node.value === null)) ||
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined')
  );
}

/**
 * An `isEmpty` initializer is gated when it excludes failure. A ternary is judged branch by branch,
 * like a status chain: the branch that can be true on a failed load must be gated, either by its
 * own expression or by the test that selects it (a consequent by a test that excludes failure, an
 * alternate by a test that catches it).
 */
function initializerIsGated(
  expression: TSESTree.Node,
  names: Names,
  keys: VisitorKeys,
  relevantPath = false,
): boolean {
  const inner = peel(expression);
  if (isNeverTrue(inner)) {
    return true;
  }
  if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
    // A test on the way in that reads a loading flag or data makes every branch below it relevant.
    const onPath = relevantPath || isRelevant(inner.test, names, keys);
    return (
      (excludesFailure(inner.test, names) ||
        !(onPath || isRelevant(inner.consequent, names, keys)) ||
        initializerIsGated(inner.consequent, names, keys, onPath)) &&
      (coversFailure(inner.test, names) ||
        !(onPath || isRelevant(inner.alternate, names, keys)) ||
        initializerIsGated(inner.alternate, names, keys, onPath))
    );
  }
  return excludesFailure(inner, names);
}

/** A branch is judged only when it, or the test that selects it, reads a loading flag or the query's data. */
function isRelevant(node: TSESTree.Node, names: Names, keys: VisitorKeys): boolean {
  return readsLoadingFlag(node, keys) || walkSome(node, keys, (child) => isDataRef(child, names));
}

/** Objects whose loading flag the expression reads (`a.isLoading`) are query results too. */
function withLoadingObjects(names: Names, root: TSESTree.Node, keys: VisitorKeys): Names {
  const found = new Set(names.queryResults);
  forEachDescendant(root, keys, (node) => {
    if (
      node.type === AST_NODE_TYPES.MemberExpression &&
      !node.computed &&
      node.property.type === AST_NODE_TYPES.Identifier &&
      LOADING_FLAGS.has(node.property.name) &&
      node.object.type === AST_NODE_TYPES.Identifier
    ) {
      found.add(node.object.name);
    }
  });
  return { ...names, queryResults: found };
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

function exits(statement: TSESTree.Statement): boolean {
  if (
    statement.type === AST_NODE_TYPES.ReturnStatement ||
    statement.type === AST_NODE_TYPES.ThrowStatement
  ) {
    return true;
  }
  if (statement.type === AST_NODE_TYPES.BlockStatement) {
    const last = statement.body[statement.body.length - 1];
    return last !== undefined && exits(last);
  }
  return false;
}

/** True when an earlier `if (<failure>) return` in the same function body guards `node`. */
function guardedByEarlyExit(node: TSESTree.Node, names: Names): boolean {
  let child: TSESTree.Node = node;
  for (let parent: TSESTree.Node | null | undefined = node.parent; parent; parent = parent.parent) {
    if (parent.type === AST_NODE_TYPES.BlockStatement && isFunctionNode(parent.parent)) {
      const index = parent.body.indexOf(child as TSESTree.Statement);
      return parent.body
        .slice(0, Math.max(index, 0))
        .some(
          (statement) =>
            statement.type === AST_NODE_TYPES.IfStatement &&
            statement.alternate === null &&
            exits(statement.consequent) &&
            coversFailure(statement.test, names),
        );
    }
    child = parent;
  }
  return false;
}

/** Every identifier a binding pattern declares. */
function bindingNames(pattern: TSESTree.Node, out: Set<string>): void {
  switch (pattern.type) {
    case AST_NODE_TYPES.Identifier:
      out.add(pattern.name);
      break;
    case AST_NODE_TYPES.ObjectPattern:
      for (const property of pattern.properties) {
        bindingNames(property.type === AST_NODE_TYPES.Property ? property.value : property.argument, out);
      }
      break;
    case AST_NODE_TYPES.ArrayPattern:
      for (const element of pattern.elements) {
        if (element !== null) {
          bindingNames(element, out);
        }
      }
      break;
    case AST_NODE_TYPES.AssignmentPattern:
      bindingNames(pattern.left, out);
      break;
    case AST_NODE_TYPES.RestElement:
      bindingNames(pattern.argument, out);
      break;
    default:
      break;
  }
}

/** The name of a function declaration, or of the variable an arrow or function expression is bound to. */
function functionName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.FunctionDeclaration) {
    return node.id?.name ?? null;
  }
  const parent: TSESTree.Node | undefined = node.parent;
  return parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id.type === AST_NODE_TYPES.Identifier
    ? parent.id.name
    : null;
}

/** Local names bound to error flags, data or status by a destructure, and the hook results. */
function collectNames(program: TSESTree.Program, keys: VisitorKeys, errorFlags: readonly string[]): Names {
  const errors = new Set(errorFlags);
  const data = new Set(['data']);
  const statuses = new Set<string>();
  const queryResults = new Set<string>();
  forEachDescendant(program, keys, (node) => {
    if (
      node.type === AST_NODE_TYPES.FunctionDeclaration ||
      node.type === AST_NODE_TYPES.FunctionExpression ||
      node.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      // A hook or component receives its query result as an argument or a prop.
      if (/^(?:use[A-Z]|[A-Z])/.test(functionName(node) ?? '')) {
        for (const param of node.params) {
          bindingNames(param, queryResults);
        }
      }
      return;
    }
    if (node.type === AST_NODE_TYPES.VariableDeclarator) {
      const init = node.init === null ? null : unwrapTypeWrappers(node.init);
      if (
        (node.id.type === AST_NODE_TYPES.Identifier || node.id.type === AST_NODE_TYPES.ArrayPattern) &&
        init?.type === AST_NODE_TYPES.CallExpression &&
        /^use[A-Z]/.test(lastName(init.callee) ?? '')
      ) {
        bindingNames(node.id, queryResults);
      }
      return;
    }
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
      } else if (key === 'status') {
        statuses.add(value.name);
      }
    }
  });
  return { errors, data, statuses, queryResults };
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
        'Require an `isEmpty` (or `\'empty\'` status) derived from `isLoading` or `isPending` to be gated on a negated error flag, a success flag or a data check (or to test for the error first in a status chain), so a failed first load cannot render as an empty list.',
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

    function check(expression: TSESTree.Node, at: TSESTree.Node, owner: TSESTree.Node): void {
      const judged = withLoadingObjects(names, expression, keys);
      if (
        readsLoadingFlag(expression, keys) &&
        !initializerIsGated(expression, judged, keys) &&
        !guardedByEarlyExit(owner, { ...judged, strictMembers: true }) &&
        !reported.has(at)
      ) {
        reported.add(at);
        context.report({ node: at, messageId: 'emptyWithoutErrorGate', data: { name: 'isEmpty' } });
      }
    }

    return {
      VariableDeclarator(node): void {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          node.id.name === 'isEmpty' &&
          node.init !== null
        ) {
          check(node.init, node.id, node);
        }
      },
      Property(node): void {
        if (
          node.parent.type === AST_NODE_TYPES.ObjectExpression &&
          propertyKeyName(node) === 'isEmpty'
        ) {
          check(node.value, node.key, node);
        }
      },
      ConditionalExpression(node): void {
        if (!isEmptyString(node.consequent) && !isEmptyString(node.alternate)) {
          return;
        }
        const outer = outermostConditional(node);
        const judged = withLoadingObjects(names, outer, keys);
        if (
          readsLoadingFlag(outer, keys) &&
          !branchIsGated(node, judged) &&
          !guardedByEarlyExit(outer, { ...judged, strictMembers: true }) &&
          !reported.has(outer)
        ) {
          reported.add(outer);
          context.report({ node: outer, messageId: 'emptyWithoutErrorGate', data: { name: "'empty'" } });
        }
      },
    };
  },
});
