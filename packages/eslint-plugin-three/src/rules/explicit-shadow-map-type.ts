import { AST_NODE_TYPES, type TSESTree } from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import { allowInSchema, resolveVariable, skipFile, unwrap } from '../utils/ast';
import { extraModulesSchema, fiberLocal, readThreeImports } from '../utils/imports';
import { fiberBelow, threeRevision, threeVersionSchema } from '../utils/version';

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
type MessageIds = 'deprecatedType' | 'removedType' | 'canvasShadows';

/*
 * three.js r182 made `PCFShadowMap` filter softly and deprecated
 * `PCFSoftShadowMap` for `WebGLRenderer` (migration guide, 181 to 182). From
 * r183 that renderer logs "PCFSoftShadowMap has been deprecated. Using
 * PCFShadowMap instead." and swaps the type. `WebGPURenderer` kept its own
 * soft filter until r186 (migration guide, 185 to 186), which removed it,
 * warns the same way and marked the constant `@deprecated`.
 *
 * So the release that matters depends on the renderer, which the rule reads
 * from the file's imports: a file that imports `three/webgpu` or `three/tsl`,
 * or one of `extraModules` (a re-export that may be either build), is gated on
 * r186; every other file on r182.
 *
 * React Three Fiber up to 9.x maps `<Canvas shadows>` (and `shadows={true}`,
 * `shadows="soft"`) to `PCFSoftShadowMap`, so there the shortest way to turn
 * shadows on asks for the deprecated type. Its 10.0 prereleases map all three
 * to `PCFShadowMap`, so there the shorthand is fine.
 *
 * Reported from the file's release on:
 * - every use of `PCFSoftShadowMap` imported from three.js;
 * - `<Canvas shadows>`, `shadows={true}` and `shadows="soft"`, when the
 *   project is known to run React Three Fiber below 10.
 *
 * Both versions come from an option or from disk (`utils/version.ts`). When
 * the three.js version is unknown nothing is reported, and when React Three
 * Fiber is not known to be below 10 the Canvas shapes are not.
 */

/** The three.js revision that deprecated `PCFSoftShadowMap` for `WebGLRenderer`. */
const DEPRECATED_SINCE = 182;
/** The three.js revision that removed it from `WebGPURenderer`. */
const REMOVED_FROM_WEBGPU_IN = 186;
/** The first React Three Fiber major whose `shadows` shorthand maps to `PCFShadowMap`. */
const FIBER_FIXED_IN = 10;

/** Entry points of the WebGPU build: a file that imports one renders through `WebGPURenderer`. */
const WEBGPU_MODULES = ['three/webgpu', 'three/tsl'];

function matchesModule(source: string, module: string): boolean {
  return source === module || source.startsWith(`${module}/`);
}

/** True when the file imports the WebGPU build, or a module that may re-export it. */
function mayUseWebGpu(program: TSESTree.Program, extraModules: readonly string[]): boolean {
  return program.body.some(
    (statement) =>
      statement.type === AST_NODE_TYPES.ImportDeclaration &&
      [...WEBGPU_MODULES, ...extraModules].some((module) => matchesModule(statement.source.value, module)),
  );
}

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
        'Disallow the deprecated `PCFSoftShadowMap`, named directly or selected through R3F `<Canvas shadows>`, from the three.js release that deprecated it (r182, or r186 for the WebGPU build).',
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
              'The React Three Fiber major the project uses (`9` for 9.x). Overrides what is read from disk: the `@react-three/fiber` range in the nearest `package.json` that declares it when the whole range is below 10, else the installed copy. Unset by default; when the project is not known to be below 10, `<Canvas shadows>` is not reported.',
          },
        },
      },
    ],
    messages: {
      deprecatedType:
        '`PCFSoftShadowMap` is deprecated since three.js r182 (this project is on r{{revision}}), where `PCFShadowMap` filters softly and takes its place. Use `PCFShadowMap`.',
      removedType:
        '`PCFSoftShadowMap` was removed from `WebGPURenderer` in three.js r186 (this project is on r{{revision}}), which uses `PCFShadowMap` in its place. Use `PCFShadowMap`.',
      canvasShadows:
        '`{{written}}` selects `PCFSoftShadowMap` on React Three Fiber below 10, and three.js has deprecated that type (this project is on r{{revision}}). Name the type: `shadows="percentage"` is `PCFShadowMap`, which filters softly now.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (skipFile(context, options)) return {};
    const revision = threeRevision(context, options.threeVersion);
    if (revision === null) return {};
    const program = context.sourceCode.ast;
    const webGpu = mayUseWebGpu(program, options.extraModules ?? []);
    if (revision < (webGpu ? REMOVED_FROM_WEBGPU_IN : DEPRECATED_SINCE)) return {};
    const imports = readThreeImports(program, options.extraModules);

    const canvas = fiberBelow(context, options.fiberVersion, FIBER_FIXED_IN) ? fiberLocal(imports, 'Canvas') : null;

    const reportType = (node: TSESTree.Node): void => {
      context.report({
        node,
        messageId: webGpu ? 'removedType' : 'deprecatedType',
        data: { revision: String(revision) },
      });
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
          data: { written, revision: String(revision) },
        });
      },
    };
  },
});
