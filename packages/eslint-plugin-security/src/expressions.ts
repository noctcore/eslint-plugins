import { type FunctionNode, isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

/*
 * Reading an expression through its wrappers, and the static keys of members
 * and properties. Shared by the HTML rule's modules, below all of them.
 */

/** Peels wrappers that do not change a value: type assertions, `!`, `await` and optional chains. */
export function unwrap(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  for (;;) {
    if (
      current.type === AST_NODE_TYPES.TSAsExpression ||
      current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.type === AST_NODE_TYPES.TSNonNullExpression ||
      current.type === AST_NODE_TYPES.TSTypeAssertion ||
      current.type === AST_NODE_TYPES.TSInstantiationExpression
    ) {
      current = current.expression;
    } else if (current.type === AST_NODE_TYPES.AwaitExpression) {
      current = current.argument;
    } else if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

/** The outermost node that is `node` behind the wrappers `unwrap` peels. */
export function outermost(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (current.parent != null && unwrap(current.parent) === unwrap(node)) {
    current = current.parent;
  }
  return current;
}

/** The name of a member's property: `a.b` and `a['b']`. */
export function propertyName(node: TSESTree.MemberExpression): string | null {
  if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier) {
    return node.property.name;
  }
  return node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === 'string'
    ? node.property.value
    : null;
}

/** The key of a non-computed object property, or a string or number literal key. */
export function propertyKey(property: TSESTree.Property): string | null {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
}

/** Every expression a function returns: its expression body, or each `return` outside nested functions. */
export function returnedExpressions(fn: FunctionNode): TSESTree.Node[] {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return [fn.body];
  }
  return ownNodes(fn, AST_NODE_TYPES.ReturnStatement).flatMap((statement) =>
    (statement as TSESTree.ReturnStatement).argument === null ? [] : [(statement as TSESTree.ReturnStatement).argument as TSESTree.Node],
  );
}

/** Every `yield` of a generator, outside nested functions. */
export function yieldedExpressions(fn: FunctionNode): TSESTree.YieldExpression[] {
  return fn.generator ? (ownNodes(fn, AST_NODE_TYPES.YieldExpression) as TSESTree.YieldExpression[]) : [];
}

/** The nodes of one type in a function's body, outside nested functions and classes. */
function ownNodes(fn: FunctionNode, type: AST_NODE_TYPES): TSESTree.Node[] {
  const found: TSESTree.Node[] = [];
  const walk = (node: TSESTree.Node): void => {
    if (isFunctionNode(node) || node.type === AST_NODE_TYPES.ClassBody) {
      return;
    }
    if (node.type === type) {
      found.push(node);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') {
        continue;
      }
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item !== null && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string') {
          walk(item as TSESTree.Node);
        }
      }
    }
  };
  walk(fn.body);
  return found;
}
