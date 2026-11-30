import { AST_NODE_TYPES, type TSESTree } from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import { allowInSchema, skipFile, unwrap } from '../utils/ast';
import { extraModulesSchema, fiberLocal, readThreeImports } from '../utils/imports';
import { resolveVariable } from '../utils/instanced';
import { fiberMajor, threeRevision, threeVersionSchema } from '../utils/version';

const RULE_NAME = 'explicit-shadow-map-type';

export interface ExplicitShadowMapTypeOptions {
  readonly allowIn?: readonly string[];
  /** Module specifiers besides three.js and R3F that mark a file as three.js code. */
  readonly extraModules?: readonly string[];
  /** The three.js revision the project uses, instead of the one read from disk. */
  readonly threeVersion?: number;
  /** The React Three Fiber major the project uses, instead of the one read from disk. */
  readonly fiberVersion?: number;
}

type RuleOptions = [ExplicitShadowMapTypeOptions];
type MessageIds = 'deprecatedType' | 'canvasShadows';

/*
 * three.js r182 made `PCFShadowMap` filter softly and deprecated
 * `PCFSoftShadowMap` for `WebGLRenderer` (migration guide, 181 to 182). From
 * r183 the renderer logs "PCFSoftShadowMap has been deprecated. Using
 * PCFShadowMap instead." and swaps the type; r186 removed it from
 * `WebGPURenderer` as well and marked the constant `@deprecated`.
 *
 * React Three Fiber up to 9.x maps `<Canvas shadows>` (and `shadows={true}`,
 * `shadows="soft"`) to `PCFSoftShadowMap`, so on r182 or later the shortest
 * way to turn shadows on asks for the deprecated type. Its 10.0 prereleases
 * map all three to `PCFShadowMap`, so there the shorthand is fine.
 *
 * Reported on three r182 or later:
 * - every use of `PCFSoftShadowMap` imported from three.js;
 * - `<Canvas shadows>`, `shadows={true}` and `shadows="soft"`, on React Three
 *   Fiber below 10.
 *
 * Both versions come from an option or from disk (`utils/version.ts`). When
 * the three.js version is unknown nothing is reported, and when the React
 * Three Fiber version is unknown the Canvas shapes are not.
 */

/** The three.js revision that deprecated `PCFSoftShadowMap`. */
const DEPRECATED_SINCE = 182;
/** The first React Three Fiber major whose `shadows` shorthand maps to `PCFShadowMap`. */
const FIBER_FIXED_IN = 10;

const DEPRECATED = 'PCFSoftShadowMap';

/** How a `shadows` attribute is written when it selects the soft type, else null. */
function softShadows(attribute: TSESTree.JSXAttribute): string | null {
  const value = attribute.value;
  if (value === null) return 'shadows';
  if (value.type === AST_NODE_TYPES.Literal) return value.value === 'soft' ? 'shadows="soft"' : null;
  if (value.type !== AST_NODE_TYPES.JSXExpressionContainer) return null;
  if (value.expression.type === AST_NODE_TYPES.JSXEmptyExpression) return null;
  const inner = unwrap(value.expression);
  if (inner.type === AST_NODE_TYPES.Literal) {
    if (inner.value === true) return 'shadows={true}';
    return inner.value === 'soft' ? 'shadows="soft"' : null;
  }
  if (
    inner.type === AST_NODE_TYPES.TemplateLiteral &&
    inner.expressions.length === 0 &&
    inner.quasis[0]?.value.cooked === 'soft'
  ) {
    return 'shadows="soft"';
  }
  return null;
}

export const explicitShadowMapTypeRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow the deprecated `PCFSoftShadowMap`, named directly or selected through R3F `<Canvas shadows>`, on three.js r182 or later.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          allowIn: allowInSchema,
          extraModules: extraModulesSchema,
          threeVersion: threeVersionSchema,
          fiberVersion: {
            type: 'integer',
            minimum: 1,
            description:
              'The React Three Fiber major the project uses (`9` for 9.x). Overrides the version read from disk: the lowest version of the `@react-three/fiber` range in the nearest `package.json` that declares it, else the installed copy. Unset by default; when no version can be read `<Canvas shadows>` is not reported.',
          },
        },
      },
    ],
    messages: {
      deprecatedType:
        '`PCFSoftShadowMap` is deprecated since three.js r182 (this project is on r{{revision}}), where `PCFShadowMap` filters softly and takes its place. Use `PCFShadowMap`.',
      canvasShadows:
        '`{{written}}` selects `PCFSoftShadowMap` on React Three Fiber {{fiber}}, which three.js deprecated in r182 (this project is on r{{revision}}). Name the type: `shadows="percentage"` is `PCFShadowMap`, which filters softly now.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    const revision = threeRevision(context, options.threeVersion);
    if (revision === null || revision < DEPRECATED_SINCE) return {};
    const imports = readThreeImports(context.sourceCode.ast, options.extraModules);

    const fiber = fiberMajor(context, options.fiberVersion);
    const canvas = fiber !== null && fiber < FIBER_FIXED_IN ? fiberLocal(imports, 'Canvas') : null;

    const reportType = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'deprecatedType', data: { revision: String(revision) } });
    };

    return {
      ImportSpecifier(node): void {
        if (imports.core.get(node.local.name) !== DEPRECATED) return;
        const [variable] = context.sourceCode.getDeclaredVariables(node);
        if (variable?.identifiers[0] !== node.local) return;
        for (const reference of variable.references) reportType(reference.identifier);
      },
      MemberExpression(node): void {
        if (
          node.computed ||
          node.property.type !== AST_NODE_TYPES.Identifier ||
          node.property.name !== DEPRECATED ||
          node.object.type !== AST_NODE_TYPES.Identifier ||
          !imports.namespaces.has(node.object.name)
        ) {
          return;
        }
        // A local variable that shadows the namespace import is something else.
        if (resolveVariable(context.sourceCode, node.object)?.defs[0]?.type !== 'ImportBinding') return;
        reportType(node);
      },
      JSXAttribute(node): void {
        if (canvas === null || node.name.type !== AST_NODE_TYPES.JSXIdentifier || node.name.name !== 'shadows') {
          return;
        }
        const element = node.parent;
        if (element.name.type !== AST_NODE_TYPES.JSXIdentifier || element.name.name !== canvas) return;
        const written = softShadows(node);
        if (written === null) return;
        context.report({
          node,
          messageId: 'canvasShadows',
          data: { written, fiber: String(fiber), revision: String(revision) },
        });
      },
    };
  },
});
