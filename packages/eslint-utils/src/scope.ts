import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

type Scope = TSESLint.Scope.Scope;
type Variable = TSESLint.Scope.Variable;

/**
 * Below this many child scopes a plain scan is cheaper than building and searching the index.
 * Exported for the tests, which check that their fixtures reach the indexed path.
 */
export const LINEAR_CHILD_LIMIT = 8;

/** A scope's children sorted by where their blocks start, built once per scope. */
interface ChildIndex {
  /** The `childScopes` array this index was built from. */
  readonly children: readonly Scope[];
  readonly length: number;
  /** Positions in `children`, sorted by block start; equal starts keep their source order. */
  readonly order: readonly number[];
  /** Block start of `children[order[i]]`. */
  readonly starts: readonly number[];
  /** Block end of `children[order[i]]`. */
  readonly ends: readonly number[];
  /** Largest block end among `order[0..i]`. */
  readonly reach: readonly number[];
}

/** Keyed by scope, so an index lives exactly as long as the file's scope manager. */
const CHILD_INDEX = new WeakMap<Scope, ChildIndex>();

function hasNumericRange(child: Scope): boolean {
  const range = child.block.range as readonly unknown[] | undefined;
  return Array.isArray(range) && typeof range[0] === 'number' && typeof range[1] === 'number';
}

/** A front-to-back scan, the same search `ASTUtils.getInnermostScope` makes. */
function scanChildAt(children: readonly Scope[], location: number): Scope | null {
  for (const child of children) {
    const range = child.block.range;
    if (range[0] <= location && location < range[1]) return child;
  }
  return null;
}

function childIndex(scope: Scope): ChildIndex | null {
  const children = scope.childScopes;
  const cached = CHILD_INDEX.get(scope);
  // The scope tree is fixed once analysis ends; the identity and length check only guards
  // against a tool that swapped or grew the array afterwards.
  if (cached !== undefined && cached.children === children && cached.length === children.length) return cached;
  // Parsers always give blocks numeric ranges. Anything else is left to the plain scan, which
  // reads ranges one child at a time and so fails, or not, exactly where the original would.
  if (!children.every(hasNumericRange)) return null;

  const order = children.map((_, position) => position);
  order.sort((a, b) => children[a]!.block.range[0] - children[b]!.block.range[0] || a - b);
  const starts = order.map((position) => children[position]!.block.range[0]);
  const ends = order.map((position) => children[position]!.block.range[1]);
  const reach: number[] = [];
  let furthest = -Infinity;
  for (const end of ends) {
    furthest = Math.max(furthest, end);
    reach.push(furthest);
  }
  const index: ChildIndex = { children, length: children.length, order, starts, ends, reach };
  CHILD_INDEX.set(scope, index);
  return index;
}

/**
 * The child scope whose block holds `location`, or null. When several do (TS siblings can be
 * out of order or overlap: typed declarators, decorators, nested conditional types), this is the
 * one listed first in `childScopes`, which is the one a front-to-back scan would stop at.
 */
function childAt(scope: Scope, location: number): Scope | null {
  const children = scope.childScopes;
  if (children.length >= LINEAR_CHILD_LIMIT) return indexedChildAt(scope, location);
  return scanChildAt(children, location);
}

/**
 * `childAt` through the index, whatever the number of children. Exported for the tests.
 *
 * Every child that holds `location` starts at or before it, so it sits among the sorted
 * positions `0..last`. Walking back from `last`, `reach[i] <= location` proves that no child at
 * or before `i` reaches past `location`, so the walk can stop there. Among the children it meets
 * that hold `location`, the lowest original position wins. For sorted, disjoint siblings the
 * walk stops after at most two steps.
 */
export function indexedChildAt(scope: Scope, location: number): Scope | null {
  const index = childIndex(scope);
  if (index === null) return scanChildAt(scope.childScopes, location);
  const { children, order, starts, ends, reach } = index;
  let low = 0;
  let high = starts.length - 1;
  let last = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle]! <= location) {
      last = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  let first = -1;
  for (let i = last; i >= 0 && reach[i]! > location; i -= 1) {
    if (ends[i]! > location && (first === -1 || order[i]! < first)) first = order[i]!;
  }
  return first === -1 ? null : children[first]!;
}

/**
 * The innermost scope under `initialScope` whose block holds the start of `node`, or
 * `initialScope` itself when no child does. Returns exactly what `ASTUtils.getInnermostScope`
 * returns, but searches each scope's children through an index built once per scope, so a
 * lookup from a scope with many children (a module with many functions) is not a full scan.
 */
export function getInnermostScope(initialScope: Scope, node: TSESTree.Node): Scope {
  const location = node.range[0];
  let scope = initialScope;
  for (let next = childAt(scope, location); next !== null; next = childAt(scope, location)) scope = next;
  return scope;
}

/**
 * The variable a name or an Identifier refers to, searching from `initialScope` (for an
 * Identifier, from the innermost scope under it that holds the node) out to the global scope.
 * A drop-in for `ASTUtils.findVariable`: same arguments and the same result for every input.
 */
export function findVariable(initialScope: Scope, nameOrNode: string | TSESTree.Identifier): Variable | null {
  let name: string;
  let scope: Scope | null;
  if (typeof nameOrNode === 'string') {
    name = nameOrNode;
    scope = initialScope;
  } else {
    name = nameOrNode.name;
    scope = getInnermostScope(initialScope, nameOrNode);
  }
  for (; scope != null; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable != null) return variable;
  }
  return null;
}

/** The variable `node` refers to: `findVariable(sourceCode.getScope(node), node)`. */
export function variableOf(node: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): Variable | null {
  return findVariable(sourceCode.getScope(node), node);
}
