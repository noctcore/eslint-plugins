import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import { PRISMA_READ_METHODS } from '../utils/prisma-methods';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { staticPropertyName } from '../utils/prisma-where';

const RULE_NAME = 'no-query-in-iteration';

export type NoQueryInIterationOptions = Pick<
  ReceiverOptions,
  'receiverPattern' | 'clientProperties' | 'txRootNames'
>;

type RuleOptions = [NoQueryInIterationOptions];
type MessageIds = 'queryInIteration';

/*
 * A Prisma read issued once per element of a collection is the N+1 shape: one
 * round trip per item where one `findMany({ where: { id: { in: ids } } })` or
 * an `include` would do. It is invisible in review at small N and turns into a
 * connection-pool queue and a slow endpoint when the collection grows.
 *
 * The rule reports a delegate read (`PRISMA_READ_METHODS`) whose INNERMOST loop
 * is a per-element one:
 *   - a callback of an array iterator (`xs.map(cb)`, `forEach`, `flatMap`,
 *     `filter`, `reduce`, and the rest of `ITERATOR_METHODS`), which covers
 *     `Promise.all(xs.map(async ...))`, and `Array.from(xs, cb)`;
 *   - the body of a `for...of` (including `for await`) or `for...in`;
 *   - the body of an index loop whose test reads a `.length`
 *     (`for (let i = 0; i < xs.length; i++)`).
 *
 * Batch loops are left alone: when the innermost loop around the read is a
 * `while`, a `do...while` or any other `for (;;)`, it is a keyset sweep or a
 * capped pass loop that reads a bounded page per turn, which is the remedy for
 * an unbounded read, not a defect. The innermost loop decides either way, so a
 * `map` inside a sweep is reported and a sweep inside a `for...of` over a few
 * passes is not.
 *
 * Crossing any function that is not an iterator callback ends the search: a
 * function declared in a loop body may run once or never.
 *
 * Writes are not reported: a write per element is often a deliberate
 * per-row update with per-row data, and batching it is a different trade.
 * A repository method called in a loop is not visible as a Prisma call and is
 * not reported either.
 */
const READ_METHODS: ReadonlySet<string> = new Set(PRISMA_READ_METHODS);

const ITERATOR_METHODS: ReadonlySet<string> = new Set([
  'map',
  'flatMap',
  'forEach',
  'filter',
  'reduce',
  'reduceRight',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
]);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

type FunctionNode = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression;

/** How the loop is shown in the message, or null when the function is not an iterator callback. */
function iteratorCallbackLabel(fn: FunctionNode): string | null {
  const call = fn.parent;
  if (call.type !== AST_NODE_TYPES.CallExpression || call.callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const method = staticPropertyName(call.callee);
  if (method === null) {
    return null;
  }
  if (ITERATOR_METHODS.has(method) && call.arguments[0] === fn) {
    return `.${method}()`;
  }
  const owner = call.callee.object;
  if (
    method === 'from' &&
    owner.type === AST_NODE_TYPES.Identifier &&
    owner.name === 'Array' &&
    call.arguments[1] === fn
  ) {
    return 'Array.from()';
  }
  return null;
}

/** True when a `for (;;)` test compares against a `.length`, the shape of an index loop. */
function testReadsLength(test: TSESTree.Expression | null): boolean {
  if (test?.type !== AST_NODE_TYPES.BinaryExpression) {
    return false;
  }
  return [test.left, test.right].some(
    (side) => side.type === AST_NODE_TYPES.MemberExpression && staticPropertyName(side) === 'length',
  );
}

/**
 * The per-element loop the node runs in, or null when its innermost loop is a
 * batch loop or there is none before a function boundary.
 */
function perElementLoop(node: TSESTree.Node): string | null {
  let child: TSESTree.Node = node;
  for (let current = node.parent; current; child = current, current = current.parent) {
    switch (current.type) {
      case AST_NODE_TYPES.ForOfStatement:
        if (child === current.body) {
          return 'for...of';
        }
        break;
      case AST_NODE_TYPES.ForInStatement:
        if (child === current.body) {
          return 'for...in';
        }
        break;
      case AST_NODE_TYPES.ForStatement:
        if (child === current.body) {
          return testReadsLength(current.test) ? 'for over .length' : null;
        }
        break;
      case AST_NODE_TYPES.WhileStatement:
      case AST_NODE_TYPES.DoWhileStatement:
        if (child === current.body) {
          return null;
        }
        break;
      case AST_NODE_TYPES.ArrowFunctionExpression:
      case AST_NODE_TYPES.FunctionExpression:
        return iteratorCallbackLabel(current);
      case AST_NODE_TYPES.FunctionDeclaration:
        return null;
      default:
        break;
    }
  }
  return null;
}

export const noQueryInIterationRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a Prisma read inside a per-element loop (an array iterator callback, `for...of`, `for...in` or an index loop), the N+1 shape. Keyset sweeps in `while` and `for (;;)` loops are left alone.',
    },
    schema: [optionSchema],
    messages: {
      queryInIteration:
        '`{{method}}` runs once per element inside {{loop}}, one round trip per item. Read the whole set once before the loop (`findMany` with `where: { id: { in: ids } }`, or an `include`) and look rows up from the result.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const receivers = resolveReceiverOptions(options);
    return {
      CallExpression(node): void {
        const call = matchDelegateCall(node, READ_METHODS, receivers);
        if (call === null) {
          return;
        }
        const loop = perElementLoop(node);
        if (loop !== null) {
          context.report({ node, messageId: 'queryInIteration', data: { method: call.method, loop } });
        }
      },
    };
  },
});
