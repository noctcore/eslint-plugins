import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/**
 * Reading a Prisma call's argument object and its `where` without type
 * information: static names, and one hop of binding resolution.
 *
 * One hop is what the common shape needs (`const where = { ... }` then
 * `findMany({ where })`) without pretending to follow values through calls.
 * Anything that does not resolve to a literal is opaque, and each rule decides
 * what an opaque value means for it.
 */

/** The static property name of a non-computed member expression, if it has one. */
export function staticPropertyName(node: TSESTree.MemberExpression): string | null {
  if (node.computed) {
    return null;
  }
  return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : null;
}

/**
 * Resolve a node to the object literal it stands for: itself when it already is
 * one, or the initializer of the binding a bare identifier was declared with
 * (`const where = { ... }`). Returns null for anything else, which the callers
 * read as "opaque".
 */
export function resolveObjectLiteral(
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): TSESTree.ObjectExpression | null {
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    return node;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = findVariable(scope, node);
  if (variable === null) {
    return null;
  }
  for (const def of variable.defs) {
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.node.init !== null &&
      def.node.init.type === AST_NODE_TYPES.ObjectExpression
    ) {
      return def.node.init;
    }
  }
  return null;
}
