import { AST_NODE_TYPES, calleeName, isFunctionNode, type TSESLint, type TSESTree } from '@noctcore/eslint-utils';

import { propertyName, resolveVariable, unwrap } from './ast';
import { fiberLocal, isImportBinding, threeCoreClass, type ThreeImports } from './imports';

/*
 * Without type information a member chain such as `player.position` could be
 * anything. The check here ties an expression to three.js through the file's
 * own declarations: the variable is built from a three.js class, typed as
 * one, or handed out by React Three Fiber. Anything else is "not known", and
 * a rule that needs a three.js object stays silent on it.
 */

/** Module specifiers whose named exports are three.js classes and types. */
const THREE_CORE = new Set(['three', 'three/webgpu']);

/** Fields of React Three Fiber's root state that hold a three.js object. */
const STATE_OBJECTS = new Set(['camera', 'scene']);

/** Type names of a ref object, whose one type argument is the type of `.current`. */
const REF_TYPES = new Set(['RefObject', 'MutableRefObject']);
/** Hooks that return a ref object. */
const REF_HOOKS = new Set(['useRef', 'createRef']);

function matchesModule(source: string, module: string): boolean {
  return source === module || source.startsWith(`${module}/`);
}

/** The one member of `T | null | undefined` that is not `null` or `undefined`, else null. */
function nonNullMember(node: TSESTree.TypeNode): TSESTree.TypeNode | null {
  if (node.type !== AST_NODE_TYPES.TSUnionType) return node;
  const rest = node.types.filter(
    (member) =>
      member.type !== AST_NODE_TYPES.TSNullKeyword && member.type !== AST_NODE_TYPES.TSUndefinedKeyword,
  );
  return rest.length === 1 ? (rest[0] ?? null) : null;
}

/**
 * Builds the check: true when `node` (`mesh`, `ref.current`, `state.camera`)
 * is known to be a three.js object. Known means one of:
 *
 * - a variable initialised with `new X()` for a class imported from three.js
 *   (also through `useMemo(() => new X(), [])`), or typed as a three.js type
 *   (`mesh: THREE.Mesh`, `mesh: Mesh | null`);
 * - `ref.current`, where `ref` is `useRef<X>()` / `createRef<X>()` for a
 *   three.js type `X`, `useRef(new X())`, or typed `RefObject<X>`;
 * - `camera` and `scene` from React Three Fiber: destructured from the state
 *   argument of a `useFrame` callback or from `useThree()`, read as
 *   `state.camera`, or returned by `useThree((state) => state.camera)`.
 *
 * Types count whether imported as values or as types.
 */
export function createThreeObjectCheck(
  sourceCode: Readonly<TSESLint.SourceCode>,
  imports: ThreeImports,
  extraModules: readonly string[] = [],
): (node: TSESTree.Node) => boolean {
  // Local names of three.js exports, type-only imports included.
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of sourceCode.ast.body) {
    if (statement.type !== AST_NODE_TYPES.ImportDeclaration) continue;
    const source = statement.source.value;
    if (!THREE_CORE.has(source) && !extraModules.some((module) => matchesModule(source, module))) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === AST_NODE_TYPES.ImportSpecifier) names.add(specifier.local.name);
      else namespaces.add(specifier.local.name);
    }
  }
  const useFrame = fiberLocal(imports, 'useFrame');
  const useThree = fiberLocal(imports, 'useThree');

  /** True for a type that is a three.js export: `Mesh`, `THREE.Mesh`, optionally `| null | undefined`. */
  const isThreeType = (type: TSESTree.TypeNode | undefined): boolean => {
    if (type === undefined) return false;
    const member = nonNullMember(type);
    if (member === null || member.type !== AST_NODE_TYPES.TSTypeReference) return false;
    const name = member.typeName;
    if (name.type === AST_NODE_TYPES.Identifier) return names.has(name.name) && isImportBinding(sourceCode, name);
    return (
      name.type === AST_NODE_TYPES.TSQualifiedName &&
      name.left.type === AST_NODE_TYPES.Identifier &&
      namespaces.has(name.left.name) &&
      isImportBinding(sourceCode, name.left)
    );
  };

  /** True for `RefObject<X>` / `MutableRefObject<X>` of a three.js type `X`. */
  const isThreeRefType = (type: TSESTree.TypeNode | undefined): boolean => {
    if (type === undefined) return false;
    const member = nonNullMember(type);
    if (member === null || member.type !== AST_NODE_TYPES.TSTypeReference) return false;
    const name = member.typeName;
    const last =
      name.type === AST_NODE_TYPES.Identifier
        ? name.name
        : name.type === AST_NODE_TYPES.TSQualifiedName
          ? name.right.name
          : '';
    const args = member.typeArguments?.params ?? [];
    return REF_TYPES.has(last) && args.length === 1 && isThreeType(args[0]);
  };

  const isThreeNew = (node: TSESTree.Node | null | undefined): boolean =>
    node != null && unwrap(node).type === AST_NODE_TYPES.NewExpression
      ? threeCoreClass(unwrap(node) as TSESTree.NewExpression, imports, sourceCode) !== null
      : false;

  const isCallTo = (node: TSESTree.Node | null | undefined, local: string | null): node is TSESTree.CallExpression =>
    local !== null &&
    node?.type === AST_NODE_TYPES.CallExpression &&
    node.callee.type === AST_NODE_TYPES.Identifier &&
    node.callee.name === local;

  /** True when `fn` is the callback of R3F's `useFrame` and `pattern` is its first parameter. */
  const isFrameState = (fn: TSESTree.Node, pattern: TSESTree.Node): boolean =>
    isFunctionNode(fn) && fn.params[0] === pattern && isCallTo(fn.parent, useFrame) && fn.parent.arguments[0] === fn;

  /** The key a destructured identifier is read from (`camera` in `{ camera }`, `{ camera: cam }`), or null. */
  const destructuredKey = (identifier: TSESTree.Node): { key: string; pattern: TSESTree.ObjectPattern } | null => {
    const property = identifier.parent;
    if (
      property?.type !== AST_NODE_TYPES.Property ||
      property.value !== identifier ||
      property.computed ||
      property.key.type !== AST_NODE_TYPES.Identifier ||
      property.parent.type !== AST_NODE_TYPES.ObjectPattern
    ) {
      return null;
    }
    return { key: property.key.name, pattern: property.parent };
  };

  /** What the declaration of `identifier` says: the variable is the object, or a ref to it. */
  const declared = (identifier: TSESTree.Identifier): 'object' | 'ref' | 'state' | null => {
    const definition = resolveVariable(sourceCode, identifier)?.defs[0];
    if (definition === undefined) return null;
    const name = definition.name;
    const annotation = name.type === AST_NODE_TYPES.Identifier ? name.typeAnnotation?.typeAnnotation : undefined;
    if (isThreeType(annotation)) return 'object';
    if (isThreeRefType(annotation)) return 'ref';
    const from = destructuredKey(name);

    if (definition.type === 'Parameter') {
      if (isFrameState(definition.node, name)) return 'state';
      return from !== null && STATE_OBJECTS.has(from.key) && isFrameState(definition.node, from.pattern)
        ? 'object'
        : null;
    }
    const declarator = definition.node;
    if (declarator.type !== AST_NODE_TYPES.VariableDeclarator || declarator.init === null) return null;
    const init = unwrap(declarator.init);
    if (from !== null) {
      // `const { camera } = useThree()`.
      return declarator.id === from.pattern && STATE_OBJECTS.has(from.key) && isCallTo(init, useThree) ? 'object' : null;
    }
    if (declarator.id !== name) return null;
    if (isThreeNew(init)) return 'object';
    if (init.type !== AST_NODE_TYPES.CallExpression) return null;
    const typeArgs = init.typeArguments?.params ?? [];
    const first = init.arguments[0];
    if (REF_HOOKS.has(calleeName(init.callee) ?? '')) {
      return (typeArgs.length === 1 && isThreeType(typeArgs[0])) || isThreeNew(first) ? 'ref' : null;
    }
    if (calleeName(init.callee) === 'useMemo' && first?.type === AST_NODE_TYPES.ArrowFunctionExpression) {
      return isThreeNew(first.body) ? 'object' : null;
    }
    if (isCallTo(init, useThree)) {
      // `useThree((state) => state.camera)`; without a selector the result is the state itself.
      if (first === undefined) return 'state';
      if (first.type !== AST_NODE_TYPES.ArrowFunctionExpression) return null;
      const body = unwrap(first.body);
      const param = first.params[0];
      return body.type === AST_NODE_TYPES.MemberExpression &&
        STATE_OBJECTS.has(propertyName(body) ?? '') &&
        param?.type === AST_NODE_TYPES.Identifier &&
        body.object.type === AST_NODE_TYPES.Identifier &&
        body.object.name === param.name
        ? 'object'
        : null;
    }
    return null;
  };

  return (node) => {
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.Identifier) return declared(inner) === 'object';
    if (inner.type !== AST_NODE_TYPES.MemberExpression) return false;
    const holder = unwrap(inner.object);
    if (holder.type !== AST_NODE_TYPES.Identifier) return false;
    const property = propertyName(inner);
    const kind = declared(holder);
    if (kind === 'ref') return property === 'current';
    return kind === 'state' && STATE_OBJECTS.has(property ?? '');
  };
}
