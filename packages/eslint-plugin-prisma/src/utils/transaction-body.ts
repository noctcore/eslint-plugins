import { calleeName, isFunctionNode, isNode, type VisitorKeys } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

import { isTransactionCallback } from './prisma-transaction';
import { type ResolvedReceiverOptions } from './prisma-receiver';

/**
 * Reading the body of one interactive transaction callback, in source order,
 * for the rules that reason about what happens before and after a lock.
 *
 * The body is read up to, and not into, any function nested in it: a
 * `rows.map(async (row) => ...)` runs on its own schedule, and following it
 * would turn a straight-line read of the callback into a guess.
 */

/** Raw-SQL entry points of a Prisma client. */
const RAW_SQL_METHODS: ReadonlySet<string> = new Set([
  '$queryRaw',
  '$executeRaw',
  '$queryRawUnsafe',
  '$executeRawUnsafe',
]);

/**
 * SQL that takes a lock for the rest of the transaction: a row lock
 * (`FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `FOR KEY SHARE`) or a
 * transaction-scoped advisory lock (`pg_advisory_xact_lock`).
 */
const RAW_LOCK_PATTERN = /\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b|\bFOR\s+(?:KEY\s+)?SHARE\b|\bpg_advisory_xact_lock\b/iu;

/**
 * True when the function is an interactive transaction callback: an argument
 * of `<anything>.$transaction(...)`, or of a call to one of `wrappers` (a
 * project helper that opens the transaction and hands the client over).
 */
export function isTransactionCallbackOf(
  fn: TSESTree.Node,
  wrappers: ReadonlySet<string>,
): boolean {
  if (isTransactionCallback(fn)) {
    return true;
  }
  if (wrappers.size === 0) {
    return false;
  }
  const parent = fn.parent;
  return (
    parent !== undefined &&
    parent !== null &&
    parent.type === AST_NODE_TYPES.CallExpression &&
    parent.arguments.some((argument) => argument === fn) &&
    wrappers.has(calleeName(parent.callee) ?? '')
  );
}

/**
 * The receiver options for calls inside one callback: the configured ones,
 * plus the callback's own first parameter, which is the transaction client
 * whatever it is called (`tx`, `db`, `trx`).
 */
export function receiversForCallback(
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  receivers: ResolvedReceiverOptions,
): ResolvedReceiverOptions {
  const first = fn.params[0];
  if (first === undefined || first.type !== AST_NODE_TYPES.Identifier) {
    return receivers;
  }
  return { ...receivers, txRootNames: new Set([...receivers.txRootNames, first.name]) };
}

/**
 * Every node in the callback body, nested functions excluded, in source
 * order. The callback itself is not included.
 */
export function bodyNodesInOrder(
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  keys: VisitorKeys,
): TSESTree.Node[] {
  const out: TSESTree.Node[] = [];
  const stack: TSESTree.Node[] = [fn.body];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    out.push(node);
    for (const key of keys[node.type] ?? []) {
      const value: unknown = Reflect.get(node, key);
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) {
        if (isNode(child) && !isFunctionNode(child)) {
          stack.push(child);
        }
      }
    }
  }
  return out.sort((a, b) => a.range[0] - b.range[0]);
}

/**
 * True when the node is a raw-SQL call whose text takes a lock:
 * ``tx.$queryRaw`SELECT ... FOR UPDATE` ``,
 * ``tx.$executeRaw`SELECT pg_advisory_xact_lock(...)` ``, or
 * `tx.$queryRaw(lockSql)` where `lockSql` is a local whose initializer
 * (resolved by `initializerOf`, a `Prisma.sql` template or a string) locks.
 */
export function isRawSqlLock(
  node: TSESTree.Node,
  text: (node: TSESTree.Node) => string,
  initializerOf: (identifier: TSESTree.Identifier) => TSESTree.Node | null = () => null,
): boolean {
  const callee =
    node.type === AST_NODE_TYPES.CallExpression
      ? node.callee
      : node.type === AST_NODE_TYPES.TaggedTemplateExpression
        ? node.tag
        : null;
  if (callee === null || !RAW_SQL_METHODS.has(calleeName(callee) ?? '')) {
    return false;
  }
  if (RAW_LOCK_PATTERN.test(text(node))) {
    return true;
  }
  const first = node.type === AST_NODE_TYPES.CallExpression ? node.arguments[0] : undefined;
  if (first?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const init = initializerOf(first);
  return init !== null && RAW_LOCK_PATTERN.test(text(init));
}
