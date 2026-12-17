import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { RuleContext } from '@typescript-eslint/utils/ts-eslint';

import { calleePath, unwrapTypeWrappers, walkSome } from './ast';

/**
 * Finds an object literal that holds a mock function, so `typed-mock-over-double-cast`
 * (which reports a double cast of one) and `no-double-assertion` (which leaves that
 * cast to it) share one definition and can never report the same node.
 */
export function createMockObjectDetector(
  context: Readonly<RuleContext<string, readonly unknown[]>>,
  mockFactories: ReadonlySet<string>,
): (object: TSESTree.ObjectExpression) => boolean {
  const keys = context.sourceCode.visitorKeys;

  function isMockCall(node: TSESTree.Node): boolean {
    if (node.type !== AST_NODE_TYPES.CallExpression) {
      return false;
    }
    const path = calleePath(node.callee);
    return path !== null && mockFactories.has(path);
  }

  /** True for a mock call or a call chain rooted at one (`jest.fn().mockResolvedValue(1)`). */
  function isMockValue(node: TSESTree.Node): boolean {
    const value = unwrapTypeWrappers(node);
    if (value.type !== AST_NODE_TYPES.CallExpression) {
      return false;
    }
    return (
      isMockCall(value) ||
      (value.callee.type === AST_NODE_TYPES.MemberExpression && isMockValue(value.callee.object))
    );
  }

  /** True when `identifier` is the direct target of a write of a mock: `fn = jest.fn()`. */
  function isMockWrite(identifier: TSESTree.Node): boolean {
    const parent = identifier.parent;
    if (parent?.type === AST_NODE_TYPES.VariableDeclarator) {
      return parent.id === identifier && parent.init !== null && isMockValue(parent.init);
    }
    return (
      parent?.type === AST_NODE_TYPES.AssignmentExpression &&
      parent.operator === '=' &&
      parent.left === identifier &&
      isMockValue(parent.right)
    );
  }

  /**
   * True for a property value that names a mock created earlier: `{ fn }` or
   * `{ run: fn }` where `fn` is initialised with, or assigned, a mock.
   */
  function isMockReference(node: TSESTree.Node): boolean {
    const parent = node.parent;
    if (
      node.type !== AST_NODE_TYPES.Identifier ||
      parent?.type !== AST_NODE_TYPES.Property ||
      parent.value !== node ||
      parent.parent.type !== AST_NODE_TYPES.ObjectExpression
    ) {
      return false;
    }
    const variable = findVariable(context.sourceCode.getScope(node), node);
    return (
      variable?.references.some(
        (reference) => reference.isWrite() && isMockWrite(reference.identifier),
      ) ?? false
    );
  }

  return (object) => walkSome(object, keys, (child) => isMockCall(child) || isMockReference(child));
}
