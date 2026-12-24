import path from 'node:path';

import { createFileCache, findRepoRoot, findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/*
 * Layout-independent helpers specific to this package's rules: a basename
 * accessor, a dotted-suffix test for the file-role rules, the React hook-name
 * predicate and state-setter lookup. Helpers every plugin needs (globs, callee
 * paths, walkers) come from `@noctcore/eslint-utils`.
 */

/** Basename of a file path (e.g. `TaskCard.hooks.ts`), separator-agnostic. */
export function getBasename(filename: string): string {
  return path.basename(filename.split('\\').join('/'));
}

/**
 * True when the file's basename ends with any of the given dotted suffixes
 * (`.hooks.ts`, `.queries.ts`, ...). Basename-scoped so a directory that happens
 * to share the suffix never matches, and layout-independent by design.
 */
export function matchesAnySuffix(
  filename: string,
  suffixes: readonly string[],
): boolean {
  const basename = getBasename(filename);
  return suffixes.some((suffix) => basename.endsWith(suffix));
}

/** True for a React hook identifier name (`useThing`). */
export function isHookName(name: string | undefined): boolean {
  return name !== undefined && /^use[A-Z]/.test(name);
}

const STATE_HOOKS: ReadonlySet<string> = new Set(['useState', 'useReducer']);

/** `useState(...)` / `useReducer(...)`, also through a namespace (`React.useState`). */
function isStateHookCall(node: TSESTree.Node | null): node is TSESTree.CallExpression {
  if (node?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const callee = node.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return STATE_HOOKS.has(callee.name);
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    STATE_HOOKS.has(callee.property.name)
  );
}

/**
 * The `useState` / `useReducer` call whose second destructured element
 * `identifier` is bound to (`const [x, setX] = useState(...)`,
 * `const [state, dispatch] = useReducer(...)`), or null when the name comes
 * from anywhere else: a context hook, a prop, an import, or a global such as
 * `setTimeout`.
 */
export function stateSetterSource(
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESTree.CallExpression | null {
  const variable = findVariable(scope, identifier);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    def?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.node.id.type !== AST_NODE_TYPES.ArrayPattern ||
    def.node.id.elements[1] !== def.name ||
    !isStateHookCall(def.node.init)
  ) {
    return null;
  }
  return def.node.init;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/** The dependency names a `package.json` declares, or null when it is not valid JSON. */
const manifests = createFileCache((text): ReadonlySet<string> | null => {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys((manifest[field] as object | undefined) ?? {})));
  } catch {
    return null;
  }
});

/**
 * True when a `package.json` from the file's directory up to the workspace root
 * declares `name` as a dependency of any kind. Without a workspace root the walk
 * ends at the first `package.json`, so a stray manifest higher up the disk is
 * never read.
 */
export function packageDeclares(filename: string, cwd: string, name: string): boolean {
  let dir = path.dirname(path.resolve(cwd, filename));
  const root = findRepoRoot(dir);
  for (;;) {
    const declared = manifests.get(path.join(dir, 'package.json'));
    if (declared?.has(name) === true) return true;
    const parent = path.dirname(dir);
    if (dir === root || parent === dir || (root === null && declared !== undefined)) return false;
    dir = parent;
  }
}
