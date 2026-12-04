import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

import { type ResolvedReceiverOptions, receiverLooksLikePrisma } from './prisma-receiver';
import { staticPropertyName } from './prisma-where';

/**
 * A Prisma model-delegate call: `<client>.<model>.<method>(...)`, where the
 * method is one of a given set and `<client>` looks like a Prisma client to
 * `receiverLooksLikePrisma` (a name matching `receiverPattern`, a
 * `clientProperties` member, or a `txRootNames` root).
 *
 * The client may be picked at the call site, `(tx ?? this.client).invoice`
 * or `(useTx ? tx : prisma).invoice`: either side looking like a client is
 * enough, since both are the same kind of thing. TypeScript's `!`, `as` and
 * `satisfies` wrappers are looked through.
 *
 * A delegate bound to a local first (`const delegate = tx.invoice;
 * delegate.findMany()`) has no model accessor at the call and is not matched.
 */
export interface DelegateCall {
  /** The delegate method, e.g. `findMany`. */
  readonly method: string;
  /** The model accessor, e.g. `invoice`. */
  readonly model: string;
}

function unwrapExpression(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    current = current.expression;
  }
  return current;
}

/** Whether the expression before `.<model>` looks like a Prisma client. */
export function clientLooksLikePrisma(
  node: TSESTree.Node,
  receivers: ResolvedReceiverOptions,
): boolean {
  const client = unwrapExpression(node);
  if (client.type === AST_NODE_TYPES.LogicalExpression) {
    return clientLooksLikePrisma(client.left, receivers) || clientLooksLikePrisma(client.right, receivers);
  }
  if (client.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      clientLooksLikePrisma(client.consequent, receivers) ||
      clientLooksLikePrisma(client.alternate, receivers)
    );
  }
  return receiverLooksLikePrisma(client, receivers);
}

/** The delegate call this is, or null when it is not one of `methods`. */
export function matchDelegateCall(
  node: TSESTree.CallExpression,
  methods: ReadonlySet<string>,
  receivers: ResolvedReceiverOptions,
): DelegateCall | null {
  const callee = node.callee;
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const method = staticPropertyName(callee);
  if (method === null || !methods.has(method)) {
    return null;
  }
  const accessor = unwrapExpression(callee.object);
  if (accessor.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const model = staticPropertyName(accessor);
  if (model === null || !clientLooksLikePrisma(accessor.object, receivers)) {
    return null;
  }
  return { method, model };
}
