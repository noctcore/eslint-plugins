import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { within } from './reaching-writes';
import { MUTATING_METHODS, onlyReads } from './url-origin';
import { withMayShadow } from './utils';
import {
  constDeclarator,
  handlerRole,
  importedBinding,
  isGlobal,
  localFunction,
  MAX_FLOW_DEPTH,
  memberKey,
  patternPath,
  peelTypeWrappers,
  propertyKey,
} from './value-flow';

/*
 * A raw request value (`req.query.next`) may be an array that other code can
 * change after a check read it. Only the shapes below are read; any other one
 * keeps the answer of the check alone.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type Call = TSESTree.CallExpression | TSESTree.NewExpression;

/** `Object.<name>` / `Reflect.<name>` functions that change their first argument. */
const OBJECT_WRITERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Object', new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'])],
  ['Reflect', new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf'])],
]);

/** True for a call such as `Object.assign(x, ...)` whose first argument is `node`. */
function isObjectWriterTarget(node: TSESTree.Node, call: TSESTree.Node | undefined): boolean {
  if (
    call?.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== node ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    call.callee.computed ||
    call.callee.object.type !== AST_NODE_TYPES.Identifier ||
    call.callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  return OBJECT_WRITERS.get(call.callee.object.name)?.has(call.callee.property.name) === true;
}

/**
 * The write or call that changes the value `node` holds in place: `x.push(y)`,
 * `x[0] = y`, `x.length = 0`, `x.n++`, `delete x.n`, `Object.assign(x, y)`.
 */
export function changeOf(node: TSESTree.Node): TSESTree.Node | null {
  const parent = node.parent;
  if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== node) {
    return parent !== undefined && isObjectWriterTarget(node, parent) ? parent : null;
  }
  const use = parent.parent;
  const changes =
    (use.type === AST_NODE_TYPES.AssignmentExpression && use.left === parent) ||
    (use.type === AST_NODE_TYPES.UpdateExpression && use.argument === parent) ||
    (use.type === AST_NODE_TYPES.UnaryExpression && use.operator === 'delete' && use.argument === parent) ||
    (use.type === AST_NODE_TYPES.CallExpression &&
      use.callee === parent &&
      !parent.computed &&
      parent.property.type === AST_NODE_TYPES.Identifier &&
      MUTATING_METHODS.has(parent.property.name));
  return changes ? use : null;
}

/** The nearest function around `node`, or null at the top level. */
export function enclosingFunction(node: TSESTree.Node): TSESTree.Node | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      return current;
    }
  }
  return null;
}

export function exitsBlock(node: TSESTree.Statement): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
    case AST_NODE_TYPES.BreakStatement:
    case AST_NODE_TYPES.ContinueStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement: {
      const last = node.body.at(-1);
      return last !== undefined && exitsBlock(last);
    }
    default:
      return false;
  }
}

const PATH_MODULE = /^(node:)?path(\/(posix|win32))?$/;
const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'ctx']);
/** Request fields a parser may fill with arrays. Route params and headers are strings. */
const PARSED_FIELDS: ReadonlySet<string> = new Set(['query', 'body', 'cookies']);

/** Peels type wrappers and the optional chain around a member read. */
export function peel(node: TSESTree.Node): TSESTree.Node {
  const inner = peelTypeWrappers(node);
  return inner.type === AST_NODE_TYPES.ChainExpression ? peelTypeWrappers(inner.expression) : inner;
}

/** Climbs the wrappers {@link peel} removes. */
export function outermost(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (current.parent !== undefined && peel(current.parent) === peel(node)) {
    current = current.parent;
  }
  return current;
}

/**
 * The keys `raw` reads from a request (`['query', 'next']` for
 * `req.query.next`, `['body']` for `await request.json()`), through
 * `const` bindings and patterns without defaults. Null for any other value.
 */
function requestPath(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): string[] | null {
  const node = peel(raw);
  const under = (object: TSESTree.Node, keys: readonly string[] | null): string[] | null => {
    const path = depth > MAX_FLOW_DEPTH || keys === null ? null : requestPath(object, sourceCode, depth + 1);
    return path && [...path, ...(keys ?? [])];
  };
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    return under(node.object, [memberKey(node) ?? '*']);
  }
  if (node.type === AST_NODE_TYPES.AwaitExpression) {
    const callee = node.argument.type === AST_NODE_TYPES.CallExpression ? node.argument.callee : node;
    const json = callee.type === AST_NODE_TYPES.MemberExpression && memberKey(callee) === 'json';
    return json && under(callee.object, [])?.length === 0 ? ['body'] : null;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  if (REQUEST_NAMES.has(node.name) || handlerRole(node, sourceCode) === 'request') {
    return [];
  }
  const variable = findVariable(sourceCode.getScope(node), node);
  const declarator = variable === null || withMayShadow(node, variable) ? null : constDeclarator(variable);
  const name = variable?.defs[0]?.name as TSESTree.Identifier;
  return declarator?.init == null ? null : under(declarator.init, patternPath(declarator.id, name));
}

/** The array or object literal that has `node` as a direct entry, and the key it sits under. */
function literalAround(node: TSESTree.Node): { literal: TSESTree.Node; key: string | null } | null {
  const parent = node.parent;
  if (parent?.type === AST_NODE_TYPES.ArrayExpression) {
    return { literal: parent, key: String(parent.elements.indexOf(node as TSESTree.Expression)) };
  }
  return parent?.type === AST_NODE_TYPES.Property &&
    parent.value === node &&
    parent.parent.type === AST_NODE_TYPES.ObjectExpression
    ? { literal: parent.parent, key: propertyKey(parent) }
    : null;
}

/** The call that receives `node`: `f(x)`, `f(...x)`, `f([x])`, `f({ x })`, `new F(x)`. */
function receivingCall(node: TSESTree.Node): Call | null {
  const value = outermost(node);
  const passed = outermost(literalAround(value)?.literal ?? value);
  const argument = passed.parent?.type === AST_NODE_TYPES.SpreadElement ? passed.parent : passed;
  const call = argument.parent;
  return call !== undefined && 'callee' in call && call.callee !== argument ? call : null;
}

interface HandOff {
  readonly node: TSESTree.Node;
  readonly fn: TSESTree.Node | null;
}

const HAND_OFFS = new WeakMap<Variable, readonly HandOff[]>();

/**
 * The calls that receive a raw request value, or a `const` literal that holds
 * it, and the writes into that literal's entry, last in the file first.
 */
function handOffsOf(variable: Variable, sourceCode: SourceCode, reads: (call: Call) => boolean): readonly HandOff[] {
  const cached = HAND_OFFS.get(variable);
  if (cached !== undefined) {
    return cached;
  }
  const nodes = new Set<TSESTree.Node | null>();
  const receive = (node: TSESTree.Node): void => {
    const call = receivingCall(node);
    let root: TSESTree.Node | undefined = call?.callee;
    while (root?.type === AST_NODE_TYPES.MemberExpression) {
      root = root.object;
    }
    const module = root?.type === AST_NODE_TYPES.Identifier ? importedBinding(root, sourceCode)?.module : undefined;
    // A function of `node:path` throws on an array, and `fetch` only turns it into text.
    const known =
      call === null ||
      onlyReads(call, { sourceCode }) ||
      localFunction(call.callee, sourceCode) !== null ||
      PATH_MODULE.test(module ?? '') ||
      isGlobal(call.callee, 'fetch', sourceCode) ||
      reads(call);
    nodes.add(known ? null : call);
  };
  const name = variable.defs[0]?.name;
  const keys = (name && requestPath(name, sourceCode)) ?? [];
  // `ctx.request.query` is the query of the request the context holds.
  const [field, key] = keys[0] === 'request' ? keys.slice(1) : keys;
  // A copy of another name (`const y = x`) is not followed.
  const { id, init } = constDeclarator(variable) ?? {};
  const copied = id === name && init != null && peel(init).type === AST_NODE_TYPES.Identifier;
  const raw = !copied && field !== undefined && key !== undefined && PARSED_FIELDS.has(field);
  const holders = new Map<Variable, Set<string | null>>();
  for (const { identifier } of raw ? variable.references : []) {
    receive(identifier);
    const entry = literalAround(outermost(identifier));
    const declarator = entry === null ? undefined : outermost(entry.literal).parent;
    const [holder] = declarator === undefined ? [] : sourceCode.getDeclaredVariables(declarator);
    if (entry !== null && holder !== undefined && constDeclarator(holder)?.id === holder.defs[0]?.name) {
      holders.set(holder, (holders.get(holder) ?? new Set()).add(entry.key));
    }
  }
  for (const [holder, entries] of holders) {
    for (const { identifier } of holder.references) {
      receive(identifier);
      const member = outermost(identifier).parent;
      if (member?.type === AST_NODE_TYPES.MemberExpression && entries.has(memberKey(member) ?? '')) {
        receive(member);
        nodes.add(changeOf(outermost(member)));
      }
    }
  }
  const found = [...nodes]
    .flatMap((node) => (node === null ? [] : [{ node, fn: enclosingFunction(node) }]))
    .sort((a, b) => b.node.range[0] - a.node.range[0]);
  HAND_OFFS.set(variable, found);
  return found;
}

/** True when `node` is in another branch than `use`, or above it in a branch that always leaves. */
function isOver(node: TSESTree.Node, use: TSESTree.Node): boolean {
  const above = node.range[1] <= use.range[0];
  let child = node;
  let parent = node.parent;
  for (; parent != null && !within(use, parent); child = parent, parent = parent.parent) {
    const inBranch = parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.CatchClause;
    const last = parent.type === AST_NODE_TYPES.SwitchCase ? parent.consequent.at(-1) : inBranch ? child : null;
    if (above && last != null && exitsBlock(last as TSESTree.Statement)) {
      return true;
    }
  }
  return (
    (parent?.type === AST_NODE_TYPES.IfStatement || parent?.type === AST_NODE_TYPES.ConditionalExpression) &&
    child !== parent.test &&
    !within(use, parent.test)
  );
}

/**
 * Tells whether the raw request value read at `use` may have changed after a
 * check `ran`: a hand-off between the two, or, for a use in a function nested
 * in the one of the check, any later one there. Only a hand-off written
 * directly in the function of the check or of the use counts; one in another
 * callback is not followed. Undefined when there is none.
 */
export function changedAfterCheck(
  variable: Variable,
  use: TSESTree.Node,
  sourceCode: SourceCode,
  reads: (call: Call) => boolean,
): ((ran: TSESTree.Node) => boolean) | undefined {
  const handOffs = handOffsOf(variable, sourceCode, reads);
  if (handOffs.length === 0) {
    return undefined;
  }
  const useFunction = enclosingFunction(use);
  const starts = new Map<TSESTree.Node | null, number>();
  /** Where the last hand-off of `fn` before the use starts, or -1. */
  const last = (fn: TSESTree.Node | null): number => {
    const runs = ({ node, fn: owner }: HandOff): boolean =>
      owner === fn &&
      (node.range[1] <= use.range[0] || (fn !== useFunction && !within(use, node))) &&
      !isOver(node, use);
    const start = starts.get(fn) ?? handOffs.find(runs)?.node.range[0] ?? -1;
    starts.set(fn, start);
    return start;
  };
  return (ran) => {
    const fn = enclosingFunction(ran);
    return last(fn) >= ran.range[1] || (fn !== useFunction && last(useFunction) !== -1);
  };
}
