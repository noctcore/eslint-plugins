import {
  AST_NODE_TYPES,
  calleeName,
  enclosingFunction,
  forEachDescendant,
  isFunctionNode,
  type FunctionNode,
  type TSESTree,
} from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import {
  allowInSchema,
  chainKey,
  classOf,
  propertyName,
  resolveVariable,
  rootIdentifier,
  skipFile,
  unwrap,
} from '../utils/ast';
import { extraModulesSchema } from '../utils/imports';
import {
  BATCHED_NAME,
  createBatchedMeshCheck,
  NAMES_INSTANCED_MESH,
  nearestClassBody,
} from '../utils/instanced';

const RULE_NAME = 'instanced-mesh-needs-update';

export interface InstancedMeshNeedsUpdateOptions {
  readonly allowIn?: readonly string[];
  /** Module specifiers besides three.js and R3F that mark a file as three.js code. */
  readonly extraModules?: readonly string[];
}

type RuleOptions = [InstancedMeshNeedsUpdateOptions];
type MessageIds = 'missingNeedsUpdate';

/*
 * `InstancedMesh.setMatrixAt()` and `setColorAt()` write into a CPU-side
 * array. The GPU copy is re-uploaded only when the attribute's `needsUpdate`
 * flag is set, which three.js documents as required after either call. Without
 * it the instances stay where they were on the last upload: an animation that
 * never moves, a recolor that never shows.
 *
 * Reported: the first `setMatrixAt()` (or `setColorAt()`) in a function with no
 * `.instanceMatrix.needsUpdate = ...` (or `.instanceColor.needsUpdate = ...`)
 * assignment anywhere in that function. Array callbacks (`forEach`, `map`, ...)
 * and local helpers (`const place = (i) => mesh.setMatrixAt(i, m)`) are read as
 * part of the function around them, so a loop over instances followed by one
 * flag is fine. A class method reads its whole class (`push()` writes, `end()`
 * sets the flag).
 *
 * Not reported: a function that receives the mesh as a parameter (a helper
 * whose caller sets the flag), or that hands the mesh to another call (which
 * may set it, and `scene.add(mesh)` means it has not been uploaded yet), that
 * returns the mesh, or that constructs it (`const mesh = new InstancedMesh()`):
 * a mesh still being built has never been uploaded.
 * `BatchedMesh` has a `setMatrixAt()` too and uploads by itself, so the rule
 * only runs in a file that names `InstancedMesh` (an import, a type, a `new`,
 * or R3F's `<instancedMesh>`), and skips receivers whose name says `batch` or
 * that resolve to one: the same variable, or the same class field (private
 * fields and fields of a parent class in the file included), declared or
 * written as a `BatchedMesh` and as nothing else.
 */

const WRITES = {
  setMatrixAt: 'instanceMatrix',
  setColorAt: 'instanceColor',
} as const;
type Write = keyof typeof WRITES;

const ITERATION_METHODS = new Set([
  'forEach',
  'map',
  'flatMap',
  'filter',
  'reduce',
  'some',
  'every',
  'traverse',
]);

/** True for a helper declared inside another function (`const place = () => ...`, `function place() {}`). */
function isLocalHelper(fn: FunctionNode): boolean {
  const parent = fn.parent;
  const declared =
    fn.type === AST_NODE_TYPES.FunctionDeclaration ||
    (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.init === fn);
  return declared && enclosingFunction(fn) !== null;
}

/**
 * The node whose body is read for the flag. Climbs out of array-iteration
 * callbacks and local helpers, which run as part of the function around them.
 * A class method reads its whole class, for the `begin()` / `push()` / `end()`
 * shape where one method writes and another sets the flag.
 */
function flagScope(node: TSESTree.Node): { scope: TSESTree.Node | null; chain: FunctionNode[] } {
  const chain: FunctionNode[] = [];
  for (let current = node.parent; current != null; current = current.parent) {
    if (!isFunctionNode(current)) continue;
    chain.push(current);
    const parent = current.parent;
    const isIterationCallback =
      parent.type === AST_NODE_TYPES.CallExpression &&
      parent.arguments.includes(current as TSESTree.CallExpressionArgument) &&
      ITERATION_METHODS.has(calleeName(parent.callee) ?? '');
    if (isIterationCallback || isLocalHelper(current)) continue;
    return { scope: classOf(current) ?? current, chain };
  }
  return { scope: null, chain };
}

function isParameterOf(name: string, fn: FunctionNode): boolean {
  return fn.params.some((param) => {
    const target = param.type === AST_NODE_TYPES.AssignmentPattern ? param.left : param;
    return target.type === AST_NODE_TYPES.Identifier && target.name === name;
  });
}

export const instancedMeshNeedsUpdateRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require `instanceMatrix.needsUpdate` (or `instanceColor.needsUpdate`) to be set in the function that calls `setMatrixAt()` (or `setColorAt()`) on an `InstancedMesh`.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: { allowIn: allowInSchema, extraModules: extraModulesSchema },
      },
    ],
    messages: {
      missingNeedsUpdate:
        '`{{method}}()` writes the CPU copy only. Set `{{receiver}}.{{attribute}}.needsUpdate = true` after the writes in this function, or the GPU keeps the old instances.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    if (!NAMES_INSTANCED_MESH.test(context.sourceCode.text)) return {};
    const sourceCode = context.sourceCode;
    const keys = sourceCode.visitorKeys;
    const reported = new Set<string>();
    const isBatchedMesh = createBatchedMeshCheck(context);

    /**
     * True when `scope` sets the flag, or shows the mesh has not been uploaded
     * yet or is someone else's to flag: it is built here, returned, or handed
     * to a call. "The mesh" is the receiver's own binding, resolved through
     * scope (or, for `this.x`, the same class), so a shadowing `mesh` in an
     * inner block or a nested class's `this.mesh` proves nothing about it.
     */
    const isHandled = (scope: TSESTree.Node, attribute: string, receiver: TSESTree.Node): boolean => {
      const receiverKey = chainKey(receiver);
      const receiverText = sourceCode.getText(unwrap(receiver));
      const root = rootIdentifier(receiver);
      const rootVariable = root === null ? null : resolveVariable(sourceCode, root);
      const owner = nearestClassBody(receiver);

      /** True when `node` is rooted at the receiver's own variable (or the same `this`). */
      const sameRoot = (node: TSESTree.Node): boolean => {
        const candidate = rootIdentifier(node);
        if (root === null || candidate === null) {
          return root === null && candidate === null && nearestClassBody(node) === owner;
        }
        return candidate.name === root.name && resolveVariable(sourceCode, candidate) === rootVariable;
      };
      /** True when `node` reads as the receiver itself. */
      const isReceiver = (node: TSESTree.Node): boolean => {
        if (!sameRoot(node)) return false;
        return receiverKey === null
          ? sourceCode.getText(unwrap(node)) === receiverText
          : chainKey(node) === receiverKey;
      };

      let handled = false;
      forEachDescendant(scope, keys, (node) => {
        if (handled) return;
        if (node.type === AST_NODE_TYPES.AssignmentExpression) {
          // `this.mesh = new InstancedMesh(...)`: built here, never uploaded yet.
          if (unwrap(node.right).type === AST_NODE_TYPES.NewExpression && isReceiver(node.left)) {
            handled = true;
            return;
          }
          const left = node.left;
          if (left.type !== AST_NODE_TYPES.MemberExpression || propertyName(left) !== 'needsUpdate') return;
          const holder = unwrap(left.object);
          if (holder.type === AST_NODE_TYPES.MemberExpression && propertyName(holder) === attribute) {
            handled = true;
          }
          return;
        }
        // Returned to the caller: not uploaded yet, or the caller's to flag.
        if (node.type === AST_NODE_TYPES.ReturnStatement && node.argument !== null) {
          if (isReceiver(node.argument) || (root !== null && sameRoot(node.argument))) handled = true;
          return;
        }
        if (root === null) return;
        // `const mesh = new InstancedMesh(...)`: created in this function.
        if (
          node.type === AST_NODE_TYPES.VariableDeclarator &&
          node.id === rootVariable?.defs[0]?.name &&
          node.init !== null &&
          unwrap(node.init).type === AST_NODE_TYPES.NewExpression
        ) {
          handled = true;
          return;
        }
        if (node.type !== AST_NODE_TYPES.CallExpression) return;
        if (node.arguments.some((argument) => rootIdentifier(argument) !== null && sameRoot(argument))) {
          handled = true;
        }
      });
      return handled;
    };

    return {
      CallExpression(node): void {
        const callee = node.callee;
        if (callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const method = calleeName(callee);
        if (method !== 'setMatrixAt' && method !== 'setColorAt') return;
        if (node.arguments.length !== 2) return;
        const attribute = WRITES[method as Write];
        const receiver = sourceCode.getText(unwrap(callee.object));
        if (BATCHED_NAME.test(receiver) || isBatchedMesh(callee.object)) return;

        const found = flagScope(node);
        const root = rootIdentifier(callee.object);
        if (root !== null && found.chain.some((link) => isParameterOf(root.name, link))) return;

        const scope: TSESTree.Node = found.scope ?? sourceCode.ast;
        const key = `${scope.range[0]}:${attribute}`;
        if (reported.has(key)) return;
        // The mesh's own calls (`mesh.setMatrixAt(...)`) have it as receiver, not argument.
        if (isHandled(scope, attribute, callee.object)) return;
        reported.add(key);
        context.report({
          node,
          messageId: 'missingNeedsUpdate',
          data: {
            method,
            attribute,
            receiver,
          },
        });
      },
    };
  },
});
