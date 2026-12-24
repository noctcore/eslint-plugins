import { isFunctionNode, type FunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

/** True when the module has an ES export that exists at run time. Types and the
 * bare `export {}` that marks a file as a module export nothing. */
export function hasEsmExport(program: TSESTree.Program): boolean {
  return program.body.some((statement) => {
    switch (statement.type) {
      case AST_NODE_TYPES.ExportNamedDeclaration:
        return (
          statement.exportKind !== 'type' &&
          (statement.declaration != null ||
            (statement.specifiers?.some((specifier) => specifier.exportKind !== 'type') ?? false))
        );
      case AST_NODE_TYPES.ExportDefaultDeclaration:
        return statement.declaration?.type !== AST_NODE_TYPES.TSInterfaceDeclaration;
      case AST_NODE_TYPES.ExportAllDeclaration:
        return statement.exportKind !== 'type';
      case AST_NODE_TYPES.TSExportAssignment:
        return true;
      default:
        return false;
    }
  });
}

/** Names of the functions the module declares at its top level. */
export function declaredFunctionNames(program: TSESTree.Program): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === AST_NODE_TYPES.FunctionDeclaration && statement.id) {
      names.add(statement.id.name);
    } else if (statement.type === AST_NODE_TYPES.VariableDeclaration) {
      for (const { id, init } of statement.declarations) {
        if (id.type === AST_NODE_TYPES.Identifier && init != null && isFunctionNode(init)) {
          names.add(id.name);
        }
      }
    }
  }
  return names;
}

// Functions that run as part of the statement that holds them: an `async` IIFE,
// and a `.then` or `.catch` callback on the result of a call or a dynamic import.
function continuesItsStatement(fn: FunctionNode): boolean {
  const call = fn.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (call.callee === fn) {
    return fn.async;
  }
  const { callee } = call;
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    (callee.object.type === AST_NODE_TYPES.CallExpression ||
      callee.object.type === AST_NODE_TYPES.ImportExpression) &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    (callee.property.name === 'then' || callee.property.name === 'catch')
  );
}

const atLoad = new WeakMap<TSESTree.Node, boolean>();

/**
 * True when `node` runs while the module loads: it sits in top-level statements,
 * directly or through the functions of `continuesItsStatement`. Every node on the
 * way up is cached, so many calls inside one long chain cost one walk.
 */
export function runsAtModuleLoad(node: TSESTree.Node): boolean {
  const path: TSESTree.Node[] = [];
  let result = true;
  // `parent` is null on the Program node at runtime, whatever the types say.
  for (let current: TSESTree.Node | undefined = node; current != null; current = current.parent) {
    const known = atLoad.get(current);
    if (known !== undefined) {
      result = known;
      break;
    }
    path.push(current);
    if (
      current.type === AST_NODE_TYPES.ClassBody ||
      (isFunctionNode(current) && !continuesItsStatement(current))
    ) {
      result = false;
      break;
    }
  }
  for (const visited of path) {
    atLoad.set(visited, result);
  }
  return result;
}
