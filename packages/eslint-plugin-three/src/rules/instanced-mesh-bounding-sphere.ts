import { AST_NODE_TYPES, calleeName } from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import { allowInSchema, FrameLoops, rootIdentifier, skipFile, unwrap } from '../utils/ast';
import { extraModulesSchema, readThreeImports } from '../utils/imports';
import { BATCHED_NAME, createBatchedMeshCheck, NAMES_INSTANCED_MESH, resolveVariable } from '../utils/instanced';

const RULE_NAME = 'instanced-mesh-bounding-sphere';

export interface InstancedMeshBoundingSphereOptions {
  readonly allowIn?: readonly string[];
  /** Module specifiers besides three.js and R3F that mark a file as three.js code. */
  readonly extraModules?: readonly string[];
}

type RuleOptions = [InstancedMeshBoundingSphereOptions];
type MessageIds = 'staleBoundingSphere';

/*
 * An `InstancedMesh` is frustum-culled against one bounding sphere around all
 * its instances. three.js computes that sphere the first time it needs it
 * (`Frustum.intersectsObject()`: `if (object.boundingSphere === null)
 * object.computeBoundingSphere()`) and never again, and its docs say so: "You
 * may need to recompute the bounding sphere if an instance is transformed via
 * setMatrixAt()". When instances later leave the volume they had on that
 * first frame, the whole mesh disappears while it is still on screen, as soon
 * as the old sphere leaves the view.
 *
 * Whether instances leave that volume is a runtime fact, so this is advice,
 * not a proof, and the rule is opt-in. It reports the one shape where the
 * question always applies, and stays silent on everything else:
 *
 * - `setMatrixAt()` inside a frame loop (instances that move every frame),
 * - in a file that creates an instanced mesh itself (`new InstancedMesh()` or
 *   R3F's `<instancedMesh>`),
 * - and that never mentions `computeBoundingSphere`, `boundingSphere` or
 *   `frustumCulled` anywhere: one mention means the author has dealt with
 *   culling, and the rule does not check which mesh it was for.
 *
 * Not reported: a mesh that arrives as a parameter or an import (the file that
 * owns it may handle culling), a `BatchedMesh` (the advice is about
 * `InstancedMesh` only), and writes outside a frame loop.
 */

/** The file builds an instanced mesh itself: `new InstancedMesh()`, `new THREE.InstancedMesh()` or `<instancedMesh>`. */
const CREATES_INSTANCED_MESH = /\bnew\s+(?:[\w$]+\s*\.\s*)?InstancedMesh\b|<instancedMesh\b/u;

/** Any mention means culling was dealt with somewhere in the file. */
const HANDLES_CULLING = /\b(?:computeBoundingSphere|boundingSphere|frustumCulled)\b/u;

export const instancedMeshBoundingSphereRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Require a file that moves `InstancedMesh` instances in a frame loop to recompute the bounding sphere or turn frustum culling off.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: { allowIn: allowInSchema, extraModules: extraModulesSchema },
      },
    ],
    messages: {
      staleBoundingSphere:
        '`{{receiver}}.setMatrixAt()` moves instances every frame, but the bounding sphere used for frustum culling is computed once, on the first frame the mesh is drawn. If instances leave that volume the whole mesh is culled while still on screen. Call `{{receiver}}.computeBoundingSphere()` after the writes, or set `frustumCulled = false`.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    const sourceCode = context.sourceCode;
    if (!NAMES_INSTANCED_MESH.test(sourceCode.text) || !CREATES_INSTANCED_MESH.test(sourceCode.text)) return {};
    if (HANDLES_CULLING.test(sourceCode.text)) return {};
    const loops = new FrameLoops(sourceCode, readThreeImports(sourceCode.ast, options.extraModules));
    if (loops.size === 0) return {};
    const isBatchedMesh = createBatchedMeshCheck(context);
    const reported = new Set<string>();

    return {
      CallExpression(node): void {
        const callee = node.callee;
        if (callee.type !== AST_NODE_TYPES.MemberExpression || calleeName(callee) !== 'setMatrixAt') return;
        if (node.arguments.length !== 2) return;
        const loop = loops.enclosingLoop(node);
        if (loop === null) return;
        const receiver = sourceCode.getText(unwrap(callee.object));
        if (BATCHED_NAME.test(receiver) || isBatchedMesh(callee.object)) return;

        // A mesh handed in from elsewhere: its owner may handle culling.
        const root = rootIdentifier(callee.object);
        if (root !== null) {
          const kind = resolveVariable(sourceCode, root)?.defs[0]?.type;
          if (kind === undefined || kind === 'Parameter' || kind === 'ImportBinding') return;
        } else if (unwrap(callee.object).type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }

        const key = `${loop.range[0]}:${receiver}`;
        if (reported.has(key)) return;
        reported.add(key);
        context.report({ node, messageId: 'staleBoundingSphere', data: { receiver } });
      },
    };
  },
});
