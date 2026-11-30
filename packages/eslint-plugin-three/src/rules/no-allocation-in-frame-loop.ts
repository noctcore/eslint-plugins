import { AST_NODE_TYPES, calleeName, enclosingFunction, type TSESTree } from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import { allowInSchema, chainKey, FrameLoops, logicalParent, propertyName, skipFile, unwrap } from '../utils/ast';
import { earlyReturnTests, firesWhenSet, isLazyInit, onlyWhenUnset } from '../utils/guards';
import {
  extraModulesSchema,
  isGpuResourceClass,
  readThreeImports,
  threeCoreClass,
} from '../utils/imports';
import { createThreeObjectCheck } from '../utils/three-objects';

const RULE_NAME = 'no-allocation-in-frame-loop';

export interface NoAllocationInFrameLoopOptions {
  readonly allowIn?: readonly string[];
  /** Module specifiers besides three.js and R3F that mark a file as three.js code. */
  readonly extraModules?: readonly string[];
}

type RuleOptions = [NoAllocationInFrameLoopOptions];
type MessageIds = 'mathAllocation' | 'resourceAllocation' | 'cloneAllocation';

/*
 * Code in a frame loop runs 60 to 120 times a second. A `new Vector3()` there
 * is thousands of short-lived objects a minute, and the garbage collector pays
 * for them in pauses that show up as dropped frames. A geometry, material or
 * texture built there is worse: each one is uploaded to the GPU and never
 * disposed. The fix is the same for both: create the object once (module
 * scope, a ref, `useMemo`) and reuse it with `.set()` / `.copy()`.
 *
 * Reported: `new X()` for a three.js math class (vectors, matrices,
 * quaternions, Euler angles, colors, boxes, spheres, rays, planes) or a GPU
 * resource class (geometries, materials, textures, render targets), imported
 * from `three`, inside a frame loop: R3F's `useFrame` callback,
 * `renderer.setAnimationLoop`'s callback, or a function that reschedules itself
 * with `requestAnimationFrame`. Inline callbacks inside the loop count too.
 *
 * Also reported: `.clone()` with no arguments on a transform field of a
 * three.js object (`mesh.position.clone()`, `camera.quaternion.clone()`,
 * `ref.current.matrixWorld.clone()`), which allocates the same way. Without
 * type information any other `.clone()` could be anything, so two things must
 * hold:
 *
 * - the object is known to be a three.js one from the file's own declarations
 *   (`utils/three-objects.ts`): built with `new`, typed, a typed ref, or the
 *   `camera` / `scene` React Three Fiber hands out. `keys.up.clone()` on an
 *   object the file says nothing about is not read;
 * - the call runs on every frame the object exists. A clone under a condition
 *   is left alone, because a snapshot taken when something happens (`if
 *   (pressed) start = camera.position.clone()`) is not a per-frame cost, and
 *   so is one after an early return on such a condition (`if (!pressed)
 *   return;`). A guard that only checks the object is there (`if
 *   (!ref.current) return;`, `if (ref.current) { ... }`, `ref.current && ...`)
 *   is not a condition.
 *
 * Not reported: lazy initialisation that runs once (`ref.current ??= new
 * Vector3()`, or `ref.current = new Vector3()` under an `if`, or after an early
 * return, that tests the same target), classes not imported from `three`, and a one-shot
 * `requestAnimationFrame(() => ...)`.
 */

const MATH_CLASSES = new Set([
  'Vector2',
  'Vector3',
  'Vector4',
  'Matrix3',
  'Matrix4',
  'Quaternion',
  'Euler',
  'Color',
  'Box2',
  'Box3',
  'Sphere',
  'Ray',
  'Plane',
  'Line3',
  'Triangle',
  'Spherical',
  'Cylindrical',
  'Frustum',
  'Raycaster',
]);

/**
 * `Object3D` and camera fields that hold a math object (a `Vector3`,
 * `Quaternion`, `Euler` or `Matrix4`), whose `clone()` allocates a new one.
 */
const TRANSFORM_FIELDS = new Set([
  'position',
  'quaternion',
  'rotation',
  'scale',
  'up',
  'matrix',
  'matrixWorld',
  'matrixWorldInverse',
  'projectionMatrix',
  'projectionMatrixInverse',
]);

/**
 * The receiver of `<object>.<field>.clone()` for a transform field
 * (`mesh.position`, `ref.current.matrixWorld`), else null.
 */
function clonedTransform(node: TSESTree.CallExpression): TSESTree.MemberExpression | null {
  if (node.arguments.length > 0 || node.callee.type !== AST_NODE_TYPES.MemberExpression) return null;
  if (calleeName(node.callee) !== 'clone') return null;
  const receiver = unwrap(node.callee.object);
  if (receiver.type !== AST_NODE_TYPES.MemberExpression) return null;
  return TRANSFORM_FIELDS.has(propertyName(receiver) ?? '') ? receiver : null;
}

/** The keys of `node` and of every chain it starts with (`a`, `a.b`, `a.b.c` for `a.b.c`). */
function chainPrefixes(node: TSESTree.Node): string[] {
  const parts = (chainKey(node) ?? '').split('.');
  return parts[0] === '' ? [] : parts.map((_, index) => parts.slice(0, index + 1).join('.'));
}

/**
 * True when `node` runs only on some frames of `loop`: it sits in a branch, or
 * after an early return, whose test is about something other than whether the
 * object in `guards` exists. `if (ref.current) { ... }`, `ref.current && ...`
 * and `if (!ref.current) return;` are existence checks; `if (pressed)` and
 * `if (!ref.current || paused) return;` are conditions.
 */
function runsOnSomeFrames(node: TSESTree.Node, loop: TSESTree.Node, guards: readonly string[]): boolean {
  const whenThere = (test: TSESTree.Node): boolean => guards.some((key) => firesWhenSet(test, key));
  const whenMissing = (test: TSESTree.Node): boolean => guards.some((key) => onlyWhenUnset(test, key));

  let child: TSESTree.Node = node;
  for (let current = node.parent; current != null && current !== loop; current = current.parent) {
    switch (current.type) {
      case AST_NODE_TYPES.IfStatement:
      case AST_NODE_TYPES.ConditionalExpression:
        if (current.test !== child && !(current.consequent === child && whenThere(current.test))) return true;
        break;
      case AST_NODE_TYPES.LogicalExpression:
        if (current.right === child && !(current.operator === '&&' && whenThere(current.left))) return true;
        break;
      case AST_NODE_TYPES.SwitchCase:
      case AST_NODE_TYPES.CatchClause:
        return true;
      default:
        break;
    }
    child = current;
  }
  // Early returns above the call, in each function between it and the loop.
  for (let point: TSESTree.Node = node; ; ) {
    if (earlyReturnTests(point).some((test) => !whenMissing(test))) return true;
    const fn = enclosingFunction(point);
    if (fn === null || fn === loop) return false;
    point = fn;
  }
}

/** The end of the method chain a call starts (`a.clone().add(b).normalize()` for `a.clone()`). */
function chainEnd(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  for (;;) {
    const { parent, child } = logicalParent(current);
    if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== child) return current;
    const call = logicalParent(parent);
    if (call.parent.type !== AST_NODE_TYPES.CallExpression || call.parent.callee !== call.child) return current;
    current = call.parent;
  }
}

export const noAllocationInFrameLoopRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow constructing three.js math objects or GPU resources, or cloning an object\'s transform fields, inside a frame loop (`useFrame`, `setAnimationLoop`, a self-scheduling `requestAnimationFrame` function).',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: { allowIn: allowInSchema, extraModules: extraModulesSchema },
      },
    ],
    messages: {
      mathAllocation:
        '`new {{name}}()` runs every frame and feeds the garbage collector, which pauses the frame to collect. Create it once (module scope, `useRef`, `useMemo`) and reuse it with `.set()` / `.copy()`.',
      resourceAllocation:
        '`new {{name}}()` runs every frame and uploads a new GPU resource each time, which is never disposed. Create it once outside the loop and update it in place.',
      cloneAllocation:
        '`{{receiver}}.clone()` runs every frame and allocates a new object each time, which feeds the garbage collector. Create one object outside the loop and fill it with `.copy({{receiver}})`.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    const program = context.sourceCode.ast;
    const imports = readThreeImports(program, options.extraModules);
    const loops = new FrameLoops(context.sourceCode, imports);
    if (loops.size === 0) return {};
    const isThreeObject = createThreeObjectCheck(context.sourceCode, imports, options.extraModules);

    return {
      NewExpression(node): void {
        const name = threeCoreClass(node, imports, context.sourceCode);
        if (name === null) return;
        const isMath = MATH_CLASSES.has(name);
        if (!isMath && !isGpuResourceClass(name)) return;
        if (loops.enclosingLoop(node) === null || isLazyInit(node, context.sourceCode.visitorKeys)) return;
        context.report({
          node,
          messageId: isMath ? 'mathAllocation' : 'resourceAllocation',
          data: { name },
        });
      },
      CallExpression(node): void {
        const receiver = clonedTransform(node);
        if (receiver === null || !isThreeObject(receiver.object)) return;
        const loop = loops.enclosingLoop(node);
        if (loop === null || runsOnSomeFrames(node, loop, chainPrefixes(receiver.object))) return;
        if (isLazyInit(chainEnd(node), context.sourceCode.visitorKeys)) return;
        context.report({
          node,
          messageId: 'cloneAllocation',
          data: { receiver: context.sourceCode.getText(receiver) },
        });
      },
    };
  },
});
