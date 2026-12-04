import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

/**
 * Where a Prisma interactive transaction begins and ends, as the rules that
 * police what runs inside one see it.
 *
 * Name and shape matching, no type information: a transaction is a call whose
 * callee is `<anything>.$transaction`, and its callback is a function passed as
 * an argument to that call. A transaction opened through a wrapper that does
 * not spell `$transaction` is not seen.
 */

/** True when the call is `<anything>.$transaction(...)`, in either form. */
export function isTransactionCall(node: TSESTree.CallExpression): boolean {
  const callee = node.callee;
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === '$transaction'
  );
}

/** True when the function is passed as an argument to a `$transaction(...)` call. */
export function isTransactionCallback(fn: TSESTree.Node): boolean {
  const parent = fn.parent;
  if (parent === undefined || parent === null || parent.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (!parent.arguments.some((argument) => argument === fn)) {
    return false;
  }
  return isTransactionCall(parent);
}

/**
 * True when the node sits anywhere inside a `$transaction` callback. "Inside"
 * is lexical ancestor containment, so a callback nested in the transaction
 * callback (a `.forEach(...)`) still counts. The array form
 * `$transaction([...])` holds no callback and never counts.
 */
export function isInsideTransactionCallback(node: TSESTree.Node): boolean {
  // `Program.parent` is null on every ESLint version, whatever its declared
  // type says, so both null and undefined end the walk.
  let current: TSESTree.Node | undefined | null = node.parent;
  while (current !== undefined && current !== null) {
    if (
      (current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        current.type === AST_NODE_TYPES.FunctionExpression) &&
      isTransactionCallback(current)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}
