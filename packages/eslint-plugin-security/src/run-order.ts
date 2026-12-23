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
const MAX_USES = 256;

export function isInside(node: TSESTree.Node, outer: TSESTree.Node): boolean {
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

const JUMPS = new WeakMap<TSESTree.Node, ReadonlySet<string>>();
const NO_JUMPS: ReadonlySet<string> = new Set();

/**
 * Where the `break` and `continue` statements inside `node`, nested functions
 * apart, go when it is outside of `node`: a label, or `break` / `continue` for
 * the nearest loop or switch.
 */
function jumpsOut(node: TSESTree.Node, sourceCode: SourceCode): ReadonlySet<string> {
  const known = JUMPS.get(node);
  if (known !== undefined) {
    return known;
  }
  let found = NO_JUMPS;
  if (node.type === AST_NODE_TYPES.BreakStatement || node.type === AST_NODE_TYPES.ContinueStatement) {
    const unlabelled = node.type === AST_NODE_TYPES.BreakStatement ? 'break' : 'continue';
    found = new Set([node.label === null ? unlabelled : `label ${node.label.name}`]);
  } else if (!isFunctionNode(node)) {
    const inner = (sourceCode.visitorKeys[node.type] ?? []).flatMap((key) => {
      const child = (node as unknown as Record<string, unknown>)[key];
      return (Array.isArray(child) ? child : [child]).flatMap((item) =>
        item !== null && typeof item === 'object' ? [...jumpsOut(item as TSESTree.Node, sourceCode)] : [],
      );
    });
    const landsHere = (jump: string): boolean =>
      (jump === 'break' && (LOOPS.has(node.type) || node.type === AST_NODE_TYPES.SwitchStatement)) ||
      (jump === 'continue' && LOOPS.has(node.type)) ||
      (node.type === AST_NODE_TYPES.LabeledStatement && jump === `label ${node.label.name}`);
    const out = inner.filter((jump) => !landsHere(jump));
    found = out.length === 0 ? NO_JUMPS : new Set(out);
  }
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

/** True when `node`, inside the function `fn`, can still run after a call of `fn` is over. */
export function runsAfter(node: TSESTree.Node, fn: TSESTree.Node, sourceCode: SourceCode): boolean {
  for (let home = homeOf(node); home !== fn && home.parent != null; home = homeOf(home)) {
    if (!runsInPlace(home, sourceCode)) {
      return true;
    }
  }
  return false;
}

/**
 * The checks after which a change can still reach a use: those that stand
 * before `until`, and those outside the lines from `from` to `to` (a loop
 * brings the change back to the use without a check outside of it).
 */
export interface Reach {
  readonly until: number;
  readonly from: number;
  readonly to: number;
}

const ALWAYS: Reach = { until: Infinity, from: 0, to: Infinity };
/** What no check lets through; the start for {@link eitherReach}. */
export const NEVER: Reach = { until: -Infinity, from: 0, to: Infinity };

/** The checks that either of two changes or uses gets past. */
export function eitherReach(a: Reach, b: Reach): Reach {
  return { until: Math.max(a.until, b.until), from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) };
}

/** True when a check at `position` does not stop a change with this reach. */
export function passesCheck({ until, from, to }: Reach, position: number): boolean {
  return position < until || position < from || position > to;
}

/** `change` lifted out of every function that `holds` does not accept, or null when one of those can run at any time. */
function liftChange(
  change: TSESTree.Node,
  deferred: boolean,
  holds: (home: TSESTree.Node) => boolean,
  sourceCode: SourceCode,
): { readonly at: TSESTree.Node; readonly home: TSESTree.Node; readonly deferred: boolean } | null {
  let at = change;
  let later = deferred;
  for (let home = homeOf(at); ; home = homeOf(at)) {
    if (holds(home)) {
      return { at, home, deferred: later };
    }
    if (home.type === AST_NODE_TYPES.FunctionDeclaration || home.parent == null) {
      return null;
    }
    // An expression cannot run before it is made; from then on it can run at any time.
    later ||= !runsInPlace(home, sourceCode);
    at = home;
  }
}

/**
 * The checks that `change` may run after and still before `use`. `deferred`
 * says that the change may come at any time after its node has run. The order
 * is read in the innermost function that holds both.
 */
export function reachOf(change: TSESTree.Node, deferred: boolean, use: TSESTree.Node, sourceCode: SourceCode): Reach {
  if (change === use) {
    return NEVER;
  }
  const lifted = liftChange(change, deferred, (home) => isInside(use, home), sourceCode);
  if (lifted === null) {
    return ALWAYS;
  }
  const { at, home, deferred: later } = lifted;
  const sameFunction = homeOf(use) === home;
  let { from, to } = NEVER;
  for (let loop = at.parent; loop != null && loop !== home; loop = loop.parent) {
    // The next round reaches the use again: only a check of its own in the loop stops that.
    if (LOOPS.has(loop.type) && (!sameFunction || isInside(use, loop))) {
      if (later) {
        return ALWAYS;
      }
      from = Math.max(from, loop.range[0]);
      to = Math.min(to, loop.range[1]);
    }
  }
  const comesFirst =
    !sameFunction ||
    (at.range[0] < use.range[1] &&
      // A callback handed to the very call that uses the value (`readFile(x, () => log(x))`) runs after the call began.
      !(later && use.type === AST_NODE_TYPES.CallExpression && use.arguments.includes(at as TSESTree.Expression)) &&
      reachesUse(at, use, sourceCode));
  return { until: comesFirst ? (later ? Infinity : at.range[1]) : -Infinity, from, to };
}

/** True when `change` may run after the check at `position`, for a value whose uses are not known. */
export function mayRunAfter(
  change: TSESTree.Node,
  deferred: boolean,
  position: number,
  sourceCode: SourceCode,
): boolean {
  const lifted = liftChange(change, deferred, (home) => position >= home.range[0], sourceCode);
  if (lifted === null || lifted.deferred || lifted.at.range[1] > position) {
    return true;
  }
  for (let loop = lifted.at.parent; loop != null && loop !== lifted.home; loop = loop.parent) {
    if (LOOPS.has(loop.type) && position > loop.range[1]) {
      return true;
    }
  }
  return false;
}

/** For a change written before the use in the same function: false when no path leads from one to the other. */
function reachesUse(at: TSESTree.Node, use: TSESTree.Node, sourceCode: SourceCode): boolean {
  let branch = at;
  let leaves = false;
  let common: TSESTree.Node = at;
  for (; !isInside(use, common) && common.parent != null; common = common.parent) {
    // After a `try` that failed or returned, its `catch` and `finally` go on, whatever the block inside it ends in.
    leaves =
      common.type !== AST_NODE_TYPES.TryStatement &&
      (leaves || (leavesFunction(common) && jumpsOut(common, sourceCode).size === 0));
    branch = common;
  }
  if (leaves && common.type !== AST_NODE_TYPES.TryStatement) {
    return false;
  }
  const isOtherArm =
    (common.type === AST_NODE_TYPES.IfStatement || common.type === AST_NODE_TYPES.ConditionalExpression) &&
    branch !== common.test &&
    !isInside(use, common.test);
  return !isOtherArm;
}
