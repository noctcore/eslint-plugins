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
import { isTransactionCallback } from '../utils/prisma-transaction';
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
 *   - the body of an index loop (`for (let i = 0; i < xs.length; i++)`: the
 *     test is `<` or `<=` against a `.length`, on a variable the init declares).
 *
 * A `$transaction` callback and a promise continuation (`.then`, `.catch`,
 * `.finally`) are looked through, so a transaction opened per element, with
 * the read inside its callback, is reported like the read itself.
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

/** The names a `for` loop's init declares (`let i = 0` gives `i`). */
function initNames(init: TSESTree.ForStatement['init']): Set<string> {
  const names = new Set<string>();
  if (init?.type === AST_NODE_TYPES.VariableDeclaration) {
    for (const declarator of init.declarations) {
      if (declarator.id.type === AST_NODE_TYPES.Identifier) {
        names.add(declarator.id.name);
      }
    }
  }
  return names;
}

/**
 * True for the shape of an index loop: `i < xs.length` or `i <= xs.length`,
 * where `i` is declared in the loop's init. A sweep that tests its own batch
 * (`for (let batch = [1]; batch.length > 0; )`) is not one.
 */
function isIndexLoop(loop: TSESTree.ForStatement): boolean {
  const test = loop.test;
  if (test?.type !== AST_NODE_TYPES.BinaryExpression || (test.operator !== '<' && test.operator !== '<=')) {
    return false;
  }
  return (
    test.left.type === AST_NODE_TYPES.Identifier &&
    initNames(loop.init).has(test.left.name) &&
    test.right.type === AST_NODE_TYPES.MemberExpression &&
    staticPropertyName(test.right) === 'length'
  );
}

/** Promise continuations, whose callback runs once per call like the code around it. */
const CONTINUATION_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally']);

/**
 * True when the function runs once for each time the code around it runs, so
 * the search for a loop continues past it: a `$transaction` callback (a
 * transaction per element is still a read per element) and a promise
 * continuation (`load(x).then((r) => ...)`).
 */
function runsWithEnclosingCode(fn: FunctionNode): boolean {
  if (isTransactionCallback(fn)) {
    return true;
  }
  const call = fn.parent;
  return (
    call.type === AST_NODE_TYPES.CallExpression &&
    call.callee.type === AST_NODE_TYPES.MemberExpression &&
    call.arguments.includes(fn) &&
    CONTINUATION_METHODS.has(staticPropertyName(call.callee) ?? '')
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
          return isIndexLoop(current) ? 'for over .length' : null;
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
        if (runsWithEnclosingCode(current)) {
          break;
        }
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
