import { isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { peelChain } from './reading-calls';
import { ELEMENT_CALLBACKS, isImmediateCallback, localFunction, MAX_FLOW_DEPTH, memberKey } from './value-flow';

/*
 * Whether a change of a value can run after a check on it and before the value
 * is used. Source order is not enough: a change in a branch that returns never
 * reaches a use after that branch, and one inside a callback can run at any
 * time after the callback was made. Whenever the order is not known, the
 * change counts.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

const LOOPS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** Most uses followed for one read; past it the use counts as unknown. */
const MAX_USES = 64;

function isInside(node: TSESTree.Node, outer: TSESTree.Node): boolean {
  return node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];
}

/** The nearest function around `node`, or the program. */
function homeOf(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  do {
    current = current.parent ?? current;
  } while (current.parent != null && !isFunctionNode(current));
  return current;
}

const USES = new WeakMap<TSESTree.Node, readonly TSESTree.Node[] | null>();

/**
 * Where the value read at `read` stops being an object others share: it is
 * made into text, or handed to the call that uses it. The value may be named
 * again on the way (`const target = ok ? x : '/'`), and then every use of that
 * name counts. Null when some use is not known.
 */
export function usesOf(read: TSESTree.Node, sourceCode: SourceCode, depth = 0): readonly TSESTree.Node[] | null {
  const known = USES.get(read);
  if (known !== undefined) {
    return known;
  }
  USES.set(read, null);
  const uses = depth > MAX_FLOW_DEPTH ? null : findUses(read, sourceCode, depth);
  USES.set(read, uses);
  return uses;
}

function findUses(read: TSESTree.Node, sourceCode: SourceCode, depth: number): readonly TSESTree.Node[] | null {
  let node = read;
  for (let parent = node.parent; parent !== undefined; node = parent, parent = parent.parent) {
    switch (parent.type) {
      case AST_NODE_TYPES.TSAsExpression:
      case AST_NODE_TYPES.TSNonNullExpression:
      case AST_NODE_TYPES.TSSatisfiesExpression:
      case AST_NODE_TYPES.TSTypeAssertion:
      case AST_NODE_TYPES.ChainExpression:
      case AST_NODE_TYPES.AwaitExpression:
      case AST_NODE_TYPES.LogicalExpression:
      case AST_NODE_TYPES.ArrayExpression:
      case AST_NODE_TYPES.ObjectExpression:
      case AST_NODE_TYPES.SpreadElement:
        continue;
      case AST_NODE_TYPES.Property:
        if (parent.value !== node) {
          return [parent];
        }
        continue;
      case AST_NODE_TYPES.ConditionalExpression:
        if (parent.test === node) {
          return [node];
        }
        continue;
      case AST_NODE_TYPES.SequenceExpression:
        if (parent.expressions.at(-1) !== node) {
          return [node];
        }
        continue;
      case AST_NODE_TYPES.TemplateLiteral:
        return parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression ? null : [parent];
      case AST_NODE_TYPES.BinaryExpression:
        return [parent];
      case AST_NODE_TYPES.IfStatement:
      case AST_NODE_TYPES.UnaryExpression:
        return [node];
      case AST_NODE_TYPES.MemberExpression: {
        if (parent.object !== node) {
          return [parent];
        }
        const call = parent.parent;
        if (call.type !== AST_NODE_TYPES.CallExpression || call.callee !== parent) {
          continue;
        }
        const method = memberKey(parent);
        return method === null || method === 'then' || ELEMENT_CALLBACKS.has(method) ? null : [call];
      }
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        return parent.callee === node || mayReturnArgument(parent, sourceCode) ? null : [parent];
      case AST_NODE_TYPES.AssignmentExpression:
        return parent.right === node &&
          parent.left.type === AST_NODE_TYPES.MemberExpression &&
          parent.parent.type === AST_NODE_TYPES.ExpressionStatement
          ? [parent]
          : null;
      case AST_NODE_TYPES.VariableDeclarator:
        return parent.init === node && parent.parent.kind === 'const' ? usesOfNames(parent, sourceCode, depth) : null;
      default:
        return null;
    }
  }
  return null;
}

/** True for a call the rules look through to its argument: a function of this file, or a `Promise` method. */
function mayReturnArgument(call: TSESTree.CallExpression | TSESTree.NewExpression, sourceCode: SourceCode): boolean {
  const callee = peelChain(call.callee);
  return (
    localFunction(callee, sourceCode) !== null ||
    (callee.type === AST_NODE_TYPES.MemberExpression &&
      callee.object.type === AST_NODE_TYPES.Identifier &&
      callee.object.name === 'Promise')
  );
}

function usesOfNames(
  declarator: TSESTree.VariableDeclarator,
  sourceCode: SourceCode,
  depth: number,
): readonly TSESTree.Node[] | null {
  const uses: TSESTree.Node[] = [];
  for (const variable of sourceCode.getDeclaredVariables(declarator)) {
    for (const reference of variable.references) {
      const found = reference.isRead() ? usesOf(reference.identifier, sourceCode, depth + 1) : [];
      if (found === null || uses.length + found.length > MAX_USES) {
        return null;
      }
      uses.push(...found);
    }
  }
  return uses;
}

const JUMPS = new WeakMap<TSESTree.Node, boolean>();

/** True when a `break` or `continue` sits anywhere in `node`, nested functions apart. */
function hasJump(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  const known = JUMPS.get(node);
  if (known !== undefined) {
    return known;
  }
  const found =
    node.type === AST_NODE_TYPES.BreakStatement ||
    node.type === AST_NODE_TYPES.ContinueStatement ||
    (!isFunctionNode(node) &&
      (sourceCode.visitorKeys[node.type] ?? []).some((key) => {
        const child = (node as unknown as Record<string, unknown>)[key];
        return (Array.isArray(child) ? child : [child]).some(
          (item) => item !== null && typeof item === 'object' && hasJump(item as TSESTree.Node, sourceCode),
        );
      }));
  JUMPS.set(node, found);
  return found;
}

/** True when the statement, or a branch ending in it, leaves the function. */
function leavesFunction(node: TSESTree.Node | undefined): boolean {
  switch (node?.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement:
      return leavesFunction(node.body.at(-1));
    case AST_NODE_TYPES.SwitchCase:
      return leavesFunction(node.consequent.at(-1));
    default:
      return false;
  }
}

/**
 * True for a function that runs to its end where it is written: a callback of
 * an array method, or one called on the spot. A promise runs its callback
 * later, and an async function or a generator goes on later.
 */
function runsInPlace(fn: TSESTree.Node, sourceCode: SourceCode): boolean {
  if (!isFunctionNode(fn) || fn.async || fn.generator) {
    return false;
  }
  const call = fn.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  return (
    call.callee === fn ||
    (isImmediateCallback(fn, sourceCode) &&
      call.callee.type === AST_NODE_TYPES.MemberExpression &&
      memberKey(call.callee) !== 'then')
  );
}

/**
 * True when `change` may run after the check at `position` and before `use`
 * (null when the use is not known). The order is read in the innermost function
 * that holds both.
 */
export function mayRunBetween(
  change: TSESTree.Node,
  position: number,
  use: TSESTree.Node | null,
  sourceCode: SourceCode,
): boolean {
  if (change === use) {
    return false;
  }
  // Lift the change out of the functions that do not hold the use (or the check, when that is all there is).
  let at = change;
  let deferred = false;
  for (let home = homeOf(at); ; home = homeOf(at)) {
    if (use === null ? position >= home.range[0] : isInside(use, home)) {
      break;
    }
    if (home.type === AST_NODE_TYPES.FunctionDeclaration || home.parent == null) {
      return true;
    }
    // An expression cannot run before it is made; from then on it can run at any time.
    deferred ||= !runsInPlace(home, sourceCode);
    at = home;
  }
  const home = homeOf(at);
  const sameFunction = use !== null && homeOf(use) === home;
  for (let loop = at.parent; loop != null && loop !== home; loop = loop.parent) {
    const repeats = LOOPS.has(loop.type) && (!sameFunction || isInside(use, loop));
    // The next round reaches the use again: only a check of its own in the loop stops that.
    if (repeats && (deferred || position < loop.range[0] || position > loop.range[1])) {
      return true;
    }
  }
  if (at.range[1] <= position) {
    return deferred;
  }
  if (!sameFunction) {
    return true;
  }
  if (at.range[0] >= use.range[1]) {
    return false;
  }
  // A callback handed to the very call that uses the value (`readFile(x, () => log(x))`) runs after the call began.
  if (deferred && use.type === AST_NODE_TYPES.CallExpression && use.arguments.includes(at as TSESTree.Expression)) {
    return false;
  }
  return reachesUse(at, use, sourceCode);
}

/** For a change written before the use in the same function: false when no path leads from one to the other. */
function reachesUse(at: TSESTree.Node, use: TSESTree.Node, sourceCode: SourceCode): boolean {
  let branch = at;
  let leaves = false;
  let caught = false;
  let common: TSESTree.Node = at;
  while (!isInside(use, common) && common.parent != null) {
    caught ||= common.type === AST_NODE_TYPES.TryStatement;
    leaves ||= leavesFunction(common) && !hasJump(common, sourceCode);
    branch = common;
    common = common.parent;
  }
  // A `catch` or `finally` runs the use after a change in the `try` that failed or returned.
  caught ||= common.type === AST_NODE_TYPES.TryStatement;
  if (leaves && !caught) {
    return false;
  }
  const isOtherArm =
    (common.type === AST_NODE_TYPES.IfStatement || common.type === AST_NODE_TYPES.ConditionalExpression) &&
    branch !== common.test &&
    !isInside(use, common.test);
  return !isOtherArm;
}
