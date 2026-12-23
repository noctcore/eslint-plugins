import {
  enclosingFunction,
  findVariable,
  forEachDescendant,
  type FunctionNode,
  isFunctionNode,
  isSelfOrAncestor,
  variableOf,
} from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { calledName, type Key, memberKey, type Path, throughPattern } from './count-paths';
import { outermost, propertyKey, returnedExpressions, unwrap, yieldedExpressions } from './expressions';
import { CONTEXT_KEYS, REQUEST_GETTER, REQUEST_HOPS, SAME_REQUEST } from './request-reads';
import { ARRAY_WRITERS } from './request-taint';
import { withMayShadow } from './utils';
import { ELEMENT_CALLBACKS, handlerRole, isConstBinding } from './value-flow';

/*
 * What a file says about its bindings and functions, for the walks in
 * `./request-count` and `./request-routes`: what is written into a binding or
 * into the object it holds, which other names hold that object, which functions
 * a call may run, and where a function gets its arguments. Each is scanned once.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type ClassNode = TSESTree.ClassDeclaration | TSESTree.ClassExpression;

/** An argument, or with `spread` a list of arguments. */
export interface Argument {
  readonly value: TSESTree.Node;
  readonly spread: boolean;
}

/** A function a call runs, with the arguments it gets there. */
export interface Target {
  readonly fn: FunctionNode;
  readonly args: readonly Argument[];
}

/** The functions a value may be. Not complete when it may also be one the file does not show. */
export interface Targets {
  readonly found: readonly Target[];
  readonly complete: boolean;
}

/** A value written into a binding, or into a part of the object it holds. */
export interface Store {
  readonly value: TSESTree.Node;
  /** Where in the binding's value it lands: `['a', 'b']` for `o.a.b = value`. */
  readonly to: Path;
  /** The last key of `to` is a position in a list (`o.push(value)`). */
  readonly listItem?: boolean;
  /** The last key of `to` when it is computed (`o[key] = value`). */
  readonly key?: TSESTree.Node;
  /** The destructuring that picks the target out of the value: the target and the whole pattern. */
  readonly pattern?: { readonly name: TSESTree.Node; readonly top: TSESTree.Node };
  /** The target takes each element of the value (`for (const x of value)`, `o.push(...value)`). */
  readonly each?: boolean;
  /** The value only adds text (`x += value`) or names keys (`for (x in value)`). */
  readonly textOnly?: boolean;
}

/** Another binding that holds the same object, or a part of it: a write through one is a write to the other. */
export interface Alias {
  readonly variable: Variable;
  /** The part of this binding's object the other one holds. */
  readonly at: Path;
  /** Where in the other one's value that part sits: `['view']` for `const page = { view }`. */
  readonly under: Path;
  /** The call that hands the object to the parameter `variable`. */
  readonly entered?: { readonly call: TSESTree.Node; readonly target: Target };
}

/** Where a function gets its arguments in this file. */
export type CallSite =
  /** A call. */
  | { readonly kind: 'call'; readonly args: readonly Argument[] }
  /** A method that calls it with the elements of a list, or with what a promise settles with. */
  | {
      readonly kind: 'callback';
      readonly receiver: TSESTree.Node;
      readonly method: string;
      readonly call: TSESTree.CallExpression;
    }
  /** A stream that calls it with its chunks. */
  | { readonly kind: 'listener'; readonly receiver: TSESTree.Node }
  /** A function of another module that takes it as the last argument (`readBody(req, (error, body) => ...)`). */
  | { readonly kind: 'given'; readonly method: string; readonly args: readonly TSESTree.Node[] };

const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'ctx']);
const ASSIGNING_OPERATORS: ReadonlySet<string> = new Set(['=', '||=', '&&=', '??=']);
/** Listener methods whose callback takes the chunks of a stream (`req.on('data', (chunk) => ...)`). */
const LISTENER_METHODS: ReadonlySet<string> = new Set(['on', 'once', 'addListener']);
const PAIR_CALLBACKS: ReadonlySet<string> = new Set(['reduce', 'reduceRight', 'sort', 'toSorted']);
/** Functions that merge the arguments after the first into the first one, and return it. */
export const MERGE_FUNCTIONS: ReadonlySet<string> = new Set([
  'assign',
  'merge',
  'mergeWith',
  'mergeDeep',
  'deepMerge',
  'deepmerge',
  'extend',
  'defaults',
  'defaultsDeep',
  'setPrototypeOf',
]);

const NOTHING: Targets = { found: [], complete: true };
const UNKNOWN: Targets = { found: [], complete: false };

export function cached<K, V>(cache: Map<K, V>, key: K, compute: () => V): V {
  const known = cache.get(key);
  if (known !== undefined) {
    return known;
  }
  const value = compute();
  cache.set(key, value);
  return value;
}

export function isAssigning(operator: string): boolean {
  return ASSIGNING_OPERATORS.has(operator);
}

function argumentsOf(nodes: readonly TSESTree.CallExpressionArgument[]): Argument[] {
  return nodes.map((node) =>
    node.type === AST_NODE_TYPES.SpreadElement ? { value: node.argument, spread: true } : { value: node, spread: false },
  );
}

/** The arguments of `fn.apply(self, list)`. */
function appliedArguments(list: TSESTree.CallExpressionArgument | undefined): Argument[] {
  if (list === undefined) {
    return [];
  }
  const inner = unwrap(list);
  return inner.type === AST_NODE_TYPES.ArrayExpression
    ? argumentsOf(inner.elements.filter((element) => element !== null))
    : [{ value: list, spread: list.type !== AST_NODE_TYPES.SpreadElement }];
}

/**
 * A call read through `call` and `apply`: `get.call(null, req)` is `get(req)`.
 * `self` is the value a borrowed method runs on (`[].slice.call(list)`).
 */
export function directCall(node: TSESTree.CallExpression | TSESTree.NewExpression): {
  readonly callee: TSESTree.Node;
  readonly args: readonly Argument[];
  readonly self: TSESTree.Node | null;
} {
  const callee = unwrap(node.callee);
  const method = callee.type === AST_NODE_TYPES.MemberExpression ? memberKey(callee) : null;
  const isReflect =
    callee.type === AST_NODE_TYPES.MemberExpression && callee.object.type === AST_NODE_TYPES.Identifier && callee.object.name === 'Reflect';
  if (callee.type !== AST_NODE_TYPES.MemberExpression || isReflect || (method !== 'call' && method !== 'apply')) {
    return { callee, args: argumentsOf(node.arguments), self: null };
  }
  const [self] = node.arguments;
  return {
    callee: unwrap(callee.object),
    args: method === 'call' ? argumentsOf(node.arguments.slice(1)) : appliedArguments(node.arguments[1]),
    self: self === undefined ? null : unwrap(self),
  };
}

/**
 * The parameters a call fills, by the position of their argument. TypeScript
 * writes the type of `this` as a first parameter no call passes.
 */
export function parametersOf(fn: FunctionNode): readonly TSESTree.Parameter[] {
  const [first] = fn.params;
  return first?.type === AST_NODE_TYPES.Identifier && first.name === 'this' ? fn.params.slice(1) : fn.params;
}

/** The function whose `arguments` a node reads: the closest one around it that is not an arrow function. */
export function argumentsOwner(node: TSESTree.Node): FunctionNode | null {
  let fn = enclosingFunction(node);
  while (fn?.type === AST_NODE_TYPES.ArrowFunctionExpression) {
    fn = enclosingFunction(fn);
  }
  return fn;
}

/** The expression a value ends up in when it is one side of `||`, `??`, `&&` or `?:`, or the end of a sequence. */
function valuePosition(node: TSESTree.Node): TSESTree.Node {
  for (let current = outermost(node); ; current = outermost(current.parent as TSESTree.Node)) {
    const parent = current.parent;
    const passes =
      parent?.type === AST_NODE_TYPES.LogicalExpression ||
      (parent?.type === AST_NODE_TYPES.ConditionalExpression && parent.test !== current) ||
      (parent?.type === AST_NODE_TYPES.SequenceExpression && parent.expressions.at(-1) === current);
    if (!passes) {
      return current;
    }
  }
}

/** The outermost object or array literal a value is written in, and where in it the value sits. */
function literalAround(node: TSESTree.Node): { readonly place: TSESTree.Node; readonly under: Path } {
  const under: Key[] = [];
  let place = valuePosition(node);
  for (let parent = place.parent; parent != null; parent = place.parent) {
    if (parent.type === AST_NODE_TYPES.Property && parent.value === place && parent.parent.type === AST_NODE_TYPES.ObjectExpression) {
      under.unshift(propertyKey(parent));
      place = valuePosition(parent.parent);
    } else if (parent.type === AST_NODE_TYPES.ArrayExpression) {
      const index = parent.elements.indexOf(place as TSESTree.Expression);
      const isShifted = parent.elements.slice(0, index).some((element) => element?.type === AST_NODE_TYPES.SpreadElement);
      under.unshift(isShifted ? null : String(index));
      place = valuePosition(parent);
    } else {
      break;
    }
  }
  return { place, under };
}

/** The whole pattern a target sits in, or the target itself. */
export function patternTop(target: TSESTree.Node): TSESTree.Node {
  let top = target;
  for (let parent = top.parent; parent != null; parent = top.parent) {
    if (
      (parent.type === AST_NODE_TYPES.Property && parent.value === top && parent.parent.type === AST_NODE_TYPES.ObjectPattern) ||
      (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === top) ||
      parent.type === AST_NODE_TYPES.ObjectPattern ||
      parent.type === AST_NODE_TYPES.ArrayPattern ||
      parent.type === AST_NODE_TYPES.RestElement
    ) {
      top = parent;
    } else {
      break;
    }
  }
  return top;
}

/** The part of a binding's object an expression around its name reads: `o.a.b`, with the last key when it is computed. */
function partRead(identifier: TSESTree.Node): {
  readonly holder: TSESTree.Node;
  readonly to: Path;
  readonly key: TSESTree.Node | undefined;
} {
  const to: Key[] = [];
  let key: TSESTree.Node | undefined;
  let holder = outermost(identifier);
  for (let parent = holder.parent; parent != null; parent = holder.parent) {
    if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== holder) {
      break;
    }
    const name = memberKey(parent);
    to.push(name);
    key = name === null ? parent.property : undefined;
    holder = outermost(parent);
  }
  return { holder, to, key };
}

/** What a write to a whole binding gives it: a declaration, an assignment, a default value, a loop. */
function wholeWrites(reference: TSESLint.Scope.Reference): Store[] {
  const value = reference.writeExpr;
  if (value == null) {
    return [];
  }
  const name = reference.identifier;
  const parent = value.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentPattern:
      return [{ value, to: [], pattern: { name, top: parent.left } }];
    case AST_NODE_TYPES.VariableDeclarator:
      return [{ value, to: [], pattern: { name, top: parent.id } }];
    case AST_NODE_TYPES.AssignmentExpression:
      if (parent.operator === '+=') {
        return [{ value, to: [], textOnly: true }];
      }
      return isAssigning(parent.operator) ? [{ value, to: [], pattern: { name, top: parent.left } }] : [];
    case AST_NODE_TYPES.ForOfStatement: {
      const left = parent.left.type === AST_NODE_TYPES.VariableDeclaration ? parent.left.declarations[0]?.id : parent.left;
      return left === undefined ? [] : [{ value, to: [], pattern: { name, top: left }, each: true }];
    }
    case AST_NODE_TYPES.ForInStatement:
      return [{ value, to: [], textOnly: true }];
    default:
      return [];
  }
}

/** The values a binding takes as they are, not through a pattern. */
function wholeValues(stores: readonly Store[]): TSESTree.Node[] {
  return stores.flatMap((store) => (store.pattern?.name === store.pattern?.top ? [store.value] : []));
}

/** What a read of a binding writes into the object it holds: `o.a = x`, `o.list.push(x)`, `Object.assign(o, x)`. */
function partWrites(identifier: TSESTree.Node): Store[] {
  const { holder, to: path, key } = partRead(identifier);
  // What an object's prototype holds is read off the object.
  const to = path.at(-1) === '__proto__' ? path.slice(0, -1) : path;
  const top = path.length > 0 ? patternTop(holder) : holder;
  const user = top.parent;
  if (path.length > 0) {
    const pattern = top === holder ? {} : { pattern: { name: holder, top } };
    const written: Store[] =
      holder.parent?.type === AST_NODE_TYPES.AssignmentPattern ? [{ value: holder.parent.right, to, key }] : [];
    if (user?.type === AST_NODE_TYPES.AssignmentExpression && user.left === top) {
      if (user.operator === '+=') {
        written.push({ value: user.right, to, key, textOnly: true });
      } else if (isAssigning(user.operator)) {
        written.push({ value: user.right, to, key, ...pattern });
      }
      return written;
    }
    if (user?.type === AST_NODE_TYPES.ForOfStatement && user.left === top) {
      return [...written, { value: user.right, to, key, ...pattern, each: true }];
    }
    if (user?.type === AST_NODE_TYPES.ForInStatement && user.left === top) {
      return [{ value: user.right, to, key, textOnly: true }];
    }
  }
  if (user?.type !== AST_NODE_TYPES.CallExpression) {
    return [];
  }
  const listItems = (args: readonly Argument[], list: Path): Store[] =>
    args.map(({ value, spread }) => ({ value, to: [...list, null], listItem: true, each: spread }));
  const { callee, args, self } = directCall(user);
  if (user.callee === holder) {
    const steps = self === null ? 1 : 2;
    return ARRAY_WRITERS.has(path.at(-steps) ?? '') ? listItems(args, path.slice(0, -steps)) : [];
  }
  const method = calledName(callee)?.method ?? '';
  if (self !== null && self === unwrap(holder) && ARRAY_WRITERS.has(method)) {
    return listItems(args, path);
  }
  // `extend(true, target, source)`: a leading boolean asks for a deep merge.
  const target = args.findIndex(({ value }) => value.type !== AST_NODE_TYPES.Literal);
  return MERGE_FUNCTIONS.has(method) && args[target]?.value === holder
    ? args.slice(target + 1).map(({ value, spread }) => ({ value, to: path, each: spread }))
    : [];
}

/** What the file says about its bindings and functions, each scanned once. */
export class CountFacts {
  private readonly requests = new Map<Variable, boolean>();
  private readonly whole = new Map<Variable, readonly Store[]>();
  private readonly parts = new Map<Variable, readonly Store[]>();
  private readonly aliases = new Map<Variable, readonly Alias[]>();
  private readonly functions = new Map<TSESTree.Node | Variable, Targets>();
  private readonly returned = new Map<FunctionNode, readonly TSESTree.Node[]>();
  private readonly yielded = new Map<FunctionNode, readonly TSESTree.YieldExpression[]>();
  private readonly called = new Map<FunctionNode, readonly CallSite[]>();
  private members: Map<string, TSESTree.MemberExpression[]> | null = null;

  constructor(readonly sourceCode: SourceCode) {}

  variable(node: TSESTree.Identifier): Variable | null {
    return variableOf(node, this.sourceCode);
  }

  isGlobal(name: string, at: TSESTree.Node): boolean {
    const variable = findVariable(this.sourceCode.getScope(at), name);
    return (variable === null || variable.defs.length === 0) && !withMayShadow(at, variable);
  }

  /**
   * True when the name is the request object: a parameter or an undeclared
   * name called so, a local taken from a request (`const { req } = ctx`), or
   * the first parameter of a route handler. A local under the name with any
   * other value is judged by that value.
   */
  isRequest(node: TSESTree.Node): boolean {
    if (node.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const variable = this.variable(node);
    if (variable === null) {
      return REQUEST_NAMES.has(node.name);
    }
    const known = this.requests.get(variable);
    if (known !== undefined) {
      return known;
    }
    // `ctx = ctx || other` asks for itself.
    this.requests.set(variable, false);
    const answer = REQUEST_NAMES.has(node.name)
      ? !this.isModuleValue(variable) && this.takesRequest(variable)
      : handlerRole(node, this.sourceCode) === 'request' && !isErrorHandler(variable);
    this.requests.set(variable, answer);
    return answer;
  }

  /** True for a name of the request, unless it is a value of the module. */
  isNamedRequest(node: TSESTree.Identifier): boolean {
    const variable = this.variable(node);
    return REQUEST_NAMES.has(node.name) && (variable === null || !this.isModuleValue(variable));
  }

  private takesRequest(variable: Variable): boolean {
    const def = variable.defs[0];
    if (def?.type === 'Parameter' && isFunctionNode(def.node)) {
      // `pending.map((request) => ...)`, `fetch(url).then((req) => ...)`.
      return this.callSites(def.node).every((site) => site.kind !== 'callback');
    }
    const stores = this.wholeStores(variable);
    return (
      stores.length === 0 ||
      stores.some(({ value, pattern, each }) => each !== true && this.givesRequest(value, pattern === undefined ? [] : throughPattern(pattern.name, pattern.top, [])))
    );
  }

  /** True when a part of a value is the request, or its context: `ctx.request`, `getRequest()`, `this.ctx`. */
  private givesRequest(node: TSESTree.Node, path: Path | null): boolean {
    const inner = unwrap(node);
    const last = path?.at(-1);
    if (last !== undefined) {
      return last !== null && isRequestKey(last) && this.holdsRequest(inner);
    }
    switch (inner.type) {
      case AST_NODE_TYPES.Identifier:
        return this.isRequest(inner);
      case AST_NODE_TYPES.MemberExpression: {
        const key = memberKey(inner);
        return key !== null && isRequestKey(key) && this.holdsRequest(unwrap(inner.object));
      }
      case AST_NODE_TYPES.LogicalExpression:
        return this.givesRequest(inner.left, []) || this.givesRequest(inner.right, []);
      case AST_NODE_TYPES.ConditionalExpression:
        return this.givesRequest(inner.consequent, []) || this.givesRequest(inner.alternate, []);
      case AST_NODE_TYPES.CallExpression:
        return this.isRequestValue(inner) || REQUEST_GETTER.test(calledName(unwrap(inner.callee))?.method ?? '');
      default:
        return false;
    }
  }

  /** True when a request may hang off a value: a context, `this`, the request itself, or a part of one. */
  private holdsRequest(node: TSESTree.Node): boolean {
    let root = node;
    while (root.type === AST_NODE_TYPES.MemberExpression) {
      root = unwrap(root.object);
    }
    return (
      root.type === AST_NODE_TYPES.ThisExpression ||
      (root.type === AST_NODE_TYPES.Identifier && (this.isRequest(root) || this.isContext(root))) ||
      this.givesRequest(root, [])
    );
  }

  /** What the file waits for to get a value it calls `req`, `request` or `ctx`: `await fetch(url)`. Null for any other name. */
  awaitedRequest(node: TSESTree.Identifier): TSESTree.Node | null {
    const variable = REQUEST_NAMES.has(node.name) ? this.variable(node) : null;
    return variable === null || this.isModuleValue(variable) ? null : awaitedSource(variable);
  }

  /** True for the request object itself: by name, at the end of a chain (`c.req`, `ctx.request`), or a copy of it. */
  isRequestValue(node: TSESTree.Node): boolean {
    if (node.type === AST_NODE_TYPES.MemberExpression) {
      const key = memberKey(node) ?? '';
      return REQUEST_HOPS.has(key) || (key === 'raw' && this.isRequestValue(unwrap(node.object)));
    }
    if (node.type === AST_NODE_TYPES.CallExpression) {
      const callee = unwrap(node.callee);
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        SAME_REQUEST.has(memberKey(callee) ?? '') &&
        this.isRequestValue(unwrap(callee.object))
      );
    }
    return this.isRequest(node);
  }

  /**
   * True when a name may hold the object a request hangs off (`c.req`,
   * `event.node.req`): one the file does not declare, or a parameter that no
   * call and no list of the file fills. A record may have a column called
   * `request`.
   */
  isContext(node: TSESTree.Identifier): boolean {
    const variable = this.variable(node);
    const def = variable?.defs[0];
    if (variable === null || def === undefined) {
      return true;
    }
    if (def.type !== 'Parameter' || !isFunctionNode(def.node) || isErrorParameter(def.node, def.name)) {
      return false;
    }
    const fn = def.node;
    return this.callSites(fn).every(
      (site) => (site.kind === 'listener' && listensToRequests(fn)) || (site.kind === 'given' && site.method !== 'catch'),
    );
  }

  /** True for a binding that is there before any request is: an import, a function, a module's `const`, a `require`. */
  private isModuleValue(variable: Variable): boolean {
    const def = variable.defs[0];
    if (def === undefined || def.type === 'Parameter') {
      return false;
    }
    if (def.type !== 'Variable') {
      return true;
    }
    if (isConstBinding(variable) && variable.scope.block.type === AST_NODE_TYPES.Program) {
      return true;
    }
    let init: TSESTree.Node | null = def.node.init;
    while (init !== null) {
      const inner = unwrap(init);
      if (inner.type === AST_NODE_TYPES.MemberExpression) {
        init = inner.object;
      } else if (inner.type === AST_NODE_TYPES.CallExpression) {
        const callee = unwrap(inner.callee);
        if (callee.type === AST_NODE_TYPES.Identifier && callee.name === 'require') {
          return this.isGlobal('require', callee);
        }
        init = callee;
      } else {
        return false;
      }
    }
    return false;
  }

  returnsOf(fn: FunctionNode): readonly TSESTree.Node[] {
    return cached(this.returned, fn, () => returnedExpressions(fn));
  }

  yieldsOf(fn: FunctionNode): readonly TSESTree.YieldExpression[] {
    return cached(this.yielded, fn, () => yieldedExpressions(fn));
  }

  /** The values written to the whole binding. */
  wholeStores(variable: Variable): readonly Store[] {
    return cached(this.whole, variable, () =>
      variable.references.flatMap((reference) => (reference.isWrite() ? wholeWrites(reference) : [])),
    );
  }

  /** The values written, through this name, into the object the binding holds. */
  partStores(variable: Variable): readonly Store[] {
    return cached(this.parts, variable, () =>
      variable.references.flatMap((reference) => (reference.isRead() ? partWrites(reference.identifier) : [])),
    );
  }

  /** The other names the binding's object goes by: a second binding, a loop variable, a parameter it is handed to. */
  aliasesOf(variable: Variable): readonly Alias[] {
    return cached(this.aliases, variable, () =>
      variable.references.flatMap((reference) => (reference.isRead() ? this.aliasesAt(reference.identifier) : [])),
    );
  }

  private aliasesAt(identifier: TSESTree.Node): Alias[] {
    const { holder, to } = partRead(identifier);
    const { place, under } = literalAround(holder);
    const holders = this.holdersOf(place, to);
    if (under.length === 0) {
      return holders;
    }
    return holders.flatMap((alias) => {
      // `alias.at` is a part of the literal the object was put in, after `to`.
      const inside = alias.at.slice(to.length);
      const isApart = under.some((key, index) => {
        const other = inside[index];
        return key !== null && other != null && key !== other;
      });
      return isApart ? [] : [{ ...alias, at: [...to, ...inside.slice(under.length)], under: under.slice(inside.length) }];
    });
  }

  /** The bindings that take the value at `place`, which holds the part `to` of an object. */
  private holdersOf(place: TSESTree.Node, to: Path): Alias[] {
    const user = place.parent;
    switch (user?.type) {
      case AST_NODE_TYPES.VariableDeclarator:
        return user.init === place ? this.namesIn(user, user.id, to) : [];
      case AST_NODE_TYPES.AssignmentExpression: {
        const variable =
          user.right === place && isAssigning(user.operator) && user.left.type === AST_NODE_TYPES.Identifier
            ? this.variable(user.left)
            : null;
        return variable === null ? [] : [{ variable, at: to, under: [] }];
      }
      case AST_NODE_TYPES.ForOfStatement: {
        const declarator = user.left.type === AST_NODE_TYPES.VariableDeclaration ? user.left.declarations[0] : undefined;
        return user.right === place && declarator !== undefined ? this.namesIn(declarator, declarator.id, [...to, null]) : [];
      }
      case AST_NODE_TYPES.CallExpression:
        return this.aliasesInCall(user, place, to);
      default:
        return [];
    }
  }

  private aliasesInCall(user: TSESTree.CallExpression, place: TSESTree.Node, to: Path): Alias[] {
    const method = to.at(-1) ?? '';
    const [first] = user.arguments;
    if (user.callee === place) {
      // `o.list.forEach((item) => { item.x = ...; })`.
      const index = method === 'reduce' || method === 'reduceRight' ? 1 : 0;
      return first !== undefined && (ELEMENT_CALLBACKS.has(method) || PAIR_CALLBACKS.has(method))
        ? this.functionsOf(first).found.flatMap(({ fn }) => this.parameterNames(fn, index, [...to.slice(0, -1), null]))
        : [];
    }
    const callee = unwrap(user.callee);
    const calls = callee.type === AST_NODE_TYPES.MemberExpression ? memberKey(callee) : null;
    if (calls === 'reduce' || calls === 'reduceRight') {
      return first !== undefined && user.arguments[1] === place
        ? this.functionsOf(first).found.flatMap(({ fn }) => this.parameterNames(fn, 0, to))
        : [];
    }
    return this.callTargets(user).found.flatMap((target) => {
      const index = target.args.findIndex(({ value }) => value === place);
      const spread = target.args.findIndex((argument) => argument.spread);
      return index === -1 || (spread !== -1 && spread <= index)
        ? []
        : this.parameterNames(target.fn, index, to).map((alias) => ({ ...alias, entered: { call: user, target } }));
    });
  }

  private parameterNames(fn: FunctionNode, index: number, at: Path): Alias[] {
    const param = parametersOf(fn)[index];
    return param === undefined || param.type === AST_NODE_TYPES.RestElement ? [] : this.namesIn(fn, param, at);
  }

  /** The bindings a pattern declares, each with the part of the value it takes. A rest element is a copy. */
  private namesIn(declaration: TSESTree.Node, top: TSESTree.Node, at: Path): Alias[] {
    return this.sourceCode.getDeclaredVariables(declaration).flatMap((variable) => {
      const name = variable.defs[0]?.name;
      if (name === undefined || !isSelfOrAncestor(top, name) || name.parent?.type === AST_NODE_TYPES.RestElement) {
        return [];
      }
      return [{ variable, at: [...at, ...(throughPattern(name, top, []) ?? [])], under: [] }];
    });
  }

  /* ---- functions a call may run ---------------------------------------- */

  /** The functions of this file a call may run, read through `call`, `apply` and `bind`. */
  callTargets(call: TSESTree.CallExpression): Targets {
    const { callee, args } = directCall(call);
    const targets = this.functionsOf(callee);
    return { ...targets, found: targets.found.map((target) => ({ fn: target.fn, args: [...target.args, ...args] })) };
  }

  /** The functions of this file a value may be, each with the arguments `bind` gave it. */
  functionsOf(node: TSESTree.Node): Targets {
    const inner = unwrap(node);
    const key = inner.type === AST_NODE_TYPES.Identifier ? (this.variable(inner) ?? inner) : inner;
    return cached(this.functions, key, () => this.resolve(inner, new Set()));
  }

  private resolve(node: TSESTree.Node, seen: Set<TSESTree.Node | Variable>): Targets {
    const inner = unwrap(node);
    if (seen.has(inner)) {
      return NOTHING;
    }
    seen.add(inner);
    if (isFunctionNode(inner)) {
      return { found: [{ fn: inner, args: [] }], complete: true };
    }
    switch (inner.type) {
      case AST_NODE_TYPES.Identifier:
        return this.resolveName(inner, seen);
      case AST_NODE_TYPES.MemberExpression: {
        const key = memberKey(inner);
        return key === null ? UNKNOWN : this.resolveAll(this.memberValues(inner.object, key, new Set()), seen);
      }
      case AST_NODE_TYPES.ConditionalExpression:
        return this.resolveAll([inner.consequent, inner.alternate], seen);
      case AST_NODE_TYPES.LogicalExpression:
        return this.resolveAll([inner.left, inner.right], seen);
      case AST_NODE_TYPES.SequenceExpression:
        return this.resolveAll(inner.expressions.slice(-1), seen);
      case AST_NODE_TYPES.AssignmentExpression:
        return this.resolveAll([inner.right], seen);
      case AST_NODE_TYPES.CallExpression:
        return this.resolveResult(inner, seen);
      default:
        return UNKNOWN;
    }
  }

  private resolveAll(nodes: readonly TSESTree.Node[] | null, seen: Set<TSESTree.Node | Variable>): Targets {
    if (nodes === null || nodes.length === 0) {
      return UNKNOWN;
    }
    const all = nodes.map((node) => this.resolve(node, seen));
    return { found: all.flatMap((targets) => targets.found), complete: all.every((targets) => targets.complete) };
  }

  private resolveName(node: TSESTree.Identifier, seen: Set<TSESTree.Node | Variable>): Targets {
    const variable = this.variable(node);
    if (variable === null || variable.defs.length === 0) {
      return UNKNOWN;
    }
    if (seen.has(variable)) {
      return NOTHING;
    }
    seen.add(variable);
    const declared = variable.defs.flatMap((def) =>
      def.type === 'FunctionName' && isFunctionNode(def.node) ? [{ fn: def.node, args: [] }] : [],
    );
    const isLocal = variable.defs.every((def) => def.type === 'FunctionName' || def.type === 'Variable');
    const stores = this.wholeStores(variable);
    const values = wholeValues(stores);
    const written = values.length === 0 ? NOTHING : this.resolveAll(values, seen);
    return {
      found: [...declared, ...written.found],
      complete: isLocal && written.complete && values.length === stores.length && declared.length + values.length > 0,
    };
  }

  /** The functions a call hands back: `bind`, a function of the file that returns one, a wrapper of another module. */
  private resolveResult(call: TSESTree.CallExpression, seen: Set<TSESTree.Node | Variable>): Targets {
    const callee = unwrap(call.callee);
    if (callee.type === AST_NODE_TYPES.MemberExpression && memberKey(callee) === 'bind') {
      const bound = argumentsOf(call.arguments.slice(1));
      const targets = this.resolve(callee.object, seen);
      return { ...targets, found: targets.found.map(({ fn, args }) => ({ fn, args: [...args, ...bound] })) };
    }
    const makers = this.resolve(directCall(call).callee, seen);
    if (makers.found.length > 0) {
      const made = this.resolveAll(
        makers.found.flatMap(({ fn }) => this.returnsOf(fn)),
        seen,
      );
      return { found: made.found, complete: made.complete && makers.complete };
    }
    // `memoize(fn)`, `wrap(fn)`: most likely `fn` with something around it.
    const wrapper = call.arguments.map((argument) => this.resolve(argument, seen));
    return { found: wrapper.flatMap((targets) => targets.found), complete: false };
  }

  /** What the file stores under a key of an object it builds or of a class it declares, or null when it shows neither. */
  private memberValues(object: TSESTree.Node, key: string, seen: Set<TSESTree.Node>): TSESTree.Node[] | null {
    const inner = unwrap(object);
    if (seen.has(inner)) {
      return null;
    }
    seen.add(inner);
    switch (inner.type) {
      case AST_NODE_TYPES.ThisExpression: {
        const owner = ownerOfThis(inner);
        return owner === null ? null : this.memberValues(owner, key, seen);
      }
      case AST_NODE_TYPES.ObjectExpression:
        return inner.properties.flatMap((property) =>
          property.type === AST_NODE_TYPES.Property && property.kind === 'init' && propertyKey(property) === key
            ? [property.value]
            : [],
        );
      case AST_NODE_TYPES.ClassDeclaration:
      case AST_NODE_TYPES.ClassExpression:
        return inner.body.body.flatMap((member) =>
          (member.type === AST_NODE_TYPES.MethodDefinition || member.type === AST_NODE_TYPES.PropertyDefinition) &&
          member.value !== null &&
          !member.computed &&
          member.key.type === AST_NODE_TYPES.Identifier &&
          member.key.name === key
            ? [member.value]
            : [],
        );
      case AST_NODE_TYPES.NewExpression:
        return this.memberValues(inner.callee, key, seen);
      case AST_NODE_TYPES.AssignmentExpression:
        return this.memberValues(inner.right, key, seen);
      case AST_NODE_TYPES.MemberExpression:
        return isModuleExports(inner) ? this.exportedValues(key) : null;
      case AST_NODE_TYPES.Identifier: {
        const variable = this.variable(inner);
        if (isModuleExports(inner)) {
          return this.exportedValues(key);
        }
        if (variable === null) {
          return null;
        }
        const classes = variable.defs.flatMap((def) => (def.type === 'ClassName' ? [def.node as ClassNode] : []));
        const holders = wholeValues(this.wholeStores(variable));
        const written = this.partStores(variable).flatMap((store) =>
          store.to.length === 1 && store.to[0] === key && store.pattern === undefined ? [store.value] : [],
        );
        return [...written, ...[...classes, ...holders].flatMap((holder) => this.memberValues(holder, key, seen) ?? [])];
      }
      default:
        return null;
    }
  }

  /** What the file writes to `exports.key` and `module.exports.key`. */
  private exportedValues(key: string): TSESTree.Node[] {
    return (this.membersByName().get(key) ?? []).flatMap((member) =>
      isModuleExports(unwrap(member.object)) &&
      member.parent.type === AST_NODE_TYPES.AssignmentExpression &&
      member.parent.left === member
        ? [member.parent.right]
        : [],
    );
  }

  /* ---- where a function gets its arguments ----------------------------- */

  /** Every place in this file that calls the function, directly, by a name, or as a callback. */
  callSites(fn: FunctionNode): readonly CallSite[] {
    return cached(this.called, fn, () => {
      const seen = new Set<TSESTree.Node>();
      const names = fn.type === AST_NODE_TYPES.FunctionDeclaration ? this.sourceCode.getDeclaredVariables(fn) : [];
      const own = names.find((variable) => variable.defs.some((def) => def.type === 'FunctionName' && def.node === fn));
      return own === undefined ? this.usesOf(fn, fn, [], seen) : this.usesOfName(own, fn, [], seen);
    });
  }

  /** The calls of the value a function's parameter holds: `resolve(...)` in `new Promise((resolve) => ...)`. */
  callsOfParameter(fn: FunctionNode, index: number): readonly CallSite[] {
    const param = parametersOf(fn)[index];
    const variable =
      param?.type === AST_NODE_TYPES.Identifier
        ? this.sourceCode.getDeclaredVariables(fn).find((candidate) => candidate.defs[0]?.name === param)
        : undefined;
    return variable === undefined ? [] : this.usesOfName(variable, null, [], new Set());
  }

  private usesOfName(
    variable: Variable,
    fn: FunctionNode | null,
    bound: readonly Argument[],
    seen: Set<TSESTree.Node>,
  ): CallSite[] {
    return variable.references.flatMap((reference) =>
      reference.isRead() ? this.usesOf(reference.identifier, fn, bound, seen) : [],
    );
  }

  /** The calls of the function `value` stands for, with the arguments `bound` in front. */
  private usesOf(
    value: TSESTree.Node,
    fn: FunctionNode | null,
    bound: readonly Argument[],
    seen: Set<TSESTree.Node>,
  ): CallSite[] {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
    const place = valuePosition(value);
    const user = place.parent;
    switch (user?.type) {
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        return user.callee === place
          ? [{ kind: 'call', args: [...bound, ...argumentsOf(user.arguments)] }]
          : this.usesAsArgument(user, place, fn, bound, seen);
      case AST_NODE_TYPES.MemberExpression: {
        const method = user.object === place ? memberKey(user) : null;
        const call = outermost(user).parent;
        if (call?.type !== AST_NODE_TYPES.CallExpression || unwrap(call.callee) !== user) {
          return [];
        }
        if (method === 'bind') {
          return this.usesOf(call, fn, [...bound, ...argumentsOf(call.arguments.slice(1))], seen);
        }
        return method === 'call' || method === 'apply' ? [{ kind: 'call', args: [...bound, ...directCall(call).args] }] : [];
      }
      case AST_NODE_TYPES.VariableDeclarator:
      case AST_NODE_TYPES.AssignmentExpression: {
        const target = user.type === AST_NODE_TYPES.VariableDeclarator ? user.id : user.left;
        if (target === place) {
          return [];
        }
        if (target.type === AST_NODE_TYPES.Identifier) {
          const variable = this.variable(target);
          return variable === null ? [] : this.usesOfName(variable, fn, bound, seen);
        }
        return target.type === AST_NODE_TYPES.MemberExpression ? this.usesOfMember(memberKey(target), fn, bound, seen) : [];
      }
      case AST_NODE_TYPES.Property:
        return user.value === place ? this.usesOfMember(propertyKey(user), fn, bound, seen) : [];
      case AST_NODE_TYPES.MethodDefinition:
      case AST_NODE_TYPES.PropertyDefinition:
        return !user.computed && user.key.type === AST_NODE_TYPES.Identifier
          ? this.usesOfMember(user.key.name, fn, bound, seen)
          : [];
      case AST_NODE_TYPES.ReturnStatement:
      case AST_NODE_TYPES.ArrowFunctionExpression: {
        // `const get = (key) => (req) => ...`: the calls of what `get(...)` returns.
        const maker = enclosingFunction(place);
        const isResult = user.type === AST_NODE_TYPES.ReturnStatement || user.body === place;
        return maker === null || !isResult ? [] : this.usesOfResult(maker, fn, bound, seen);
      }
      default:
        return [];
    }
  }

  private usesAsArgument(
    call: TSESTree.CallExpression | TSESTree.NewExpression,
    place: TSESTree.Node,
    fn: FunctionNode | null,
    bound: readonly Argument[],
    seen: Set<TSESTree.Node>,
  ): CallSite[] {
    if (call.type === AST_NODE_TYPES.NewExpression) {
      return [];
    }
    const index = call.arguments.indexOf(place as TSESTree.CallExpressionArgument);
    const callee = unwrap(call.callee);
    const method = callee.type === AST_NODE_TYPES.MemberExpression ? memberKey(callee) : null;
    if (callee.type === AST_NODE_TYPES.MemberExpression && method !== null) {
      if (index === 0 && (method === 'then' || ELEMENT_CALLBACKS.has(method) || PAIR_CALLBACKS.has(method))) {
        return [{ kind: 'callback', receiver: callee.object, method, call }];
      }
      if (index === 1 && method === 'from' && calledName(callee)?.root === 'Array') {
        return [{ kind: 'callback', receiver: call.arguments[0] as TSESTree.Node, method: 'map', call }];
      }
      if (LISTENER_METHODS.has(method)) {
        return [{ kind: 'listener', receiver: callee.object }];
      }
    }
    const targets = this.callTargets(call).found;
    if (targets.length > 0) {
      return targets.flatMap((target) => {
        const param = parametersOf(target.fn)[target.args.findIndex((argument) => argument.value === place)];
        const name = param?.type === AST_NODE_TYPES.AssignmentPattern ? param.left : param;
        const variable = this.sourceCode
          .getDeclaredVariables(target.fn)
          .find((candidate) => candidate.defs[0]?.name === name);
        return variable === undefined ? [] : this.usesOfName(variable, fn, bound, seen);
      });
    }
    const others = call.arguments.filter((argument) => argument !== place);
    return [
      { kind: 'given', method: calledName(callee)?.method ?? '', args: others },
      ...this.usesOf(call, fn, bound, seen),
    ];
  }

  /** The calls of `x.key` where `x.key` is the function. */
  private usesOfMember(
    key: Key,
    fn: FunctionNode | null,
    bound: readonly Argument[],
    seen: Set<TSESTree.Node>,
  ): CallSite[] {
    return key === null || fn === null
      ? []
      : (this.membersByName().get(key) ?? []).flatMap((member) =>
          this.functionsOf(member).found.some((target) => target.fn === fn) ? this.usesOf(member, fn, bound, seen) : [],
        );
  }

  /** The calls of what the calls of `maker` return. */
  private usesOfResult(
    maker: FunctionNode,
    fn: FunctionNode | null,
    bound: readonly Argument[],
    seen: Set<TSESTree.Node>,
  ): CallSite[] {
    const names =
      maker.type === AST_NODE_TYPES.FunctionDeclaration
        ? maker.id
        : maker.parent.type === AST_NODE_TYPES.VariableDeclarator
          ? maker.parent.id
          : null;
    const variable =
      names?.type === AST_NODE_TYPES.Identifier ? findVariable(this.sourceCode.getScope(maker.parent), names) : null;
    return (variable?.references ?? []).flatMap((reference) => {
      const place = outermost(reference.identifier);
      const call = place.parent;
      return call?.type === AST_NODE_TYPES.CallExpression && call.callee === place ? this.usesOf(call, fn, bound, seen) : [];
    });
  }

  private membersByName(): Map<string, TSESTree.MemberExpression[]> {
    if (this.members === null) {
      const members = new Map<string, TSESTree.MemberExpression[]>();
      forEachDescendant(this.sourceCode.ast, this.sourceCode.visitorKeys, (node) => {
        const key = node.type === AST_NODE_TYPES.MemberExpression ? memberKey(node) : null;
        if (key !== null) {
          cached(members, key, () => []).push(node as TSESTree.MemberExpression);
        }
      });
      this.members = members;
    }
    return this.members;
  }
}

function isRequestKey(key: string): boolean {
  return SAME_REQUEST.has(key) || CONTEXT_KEYS.has(key);
}

/** `(err, req, res, next) => ...`, `onError(error, res)`: an error may keep the request that failed, one the server sent. */
function isErrorParameter(fn: FunctionNode, name: TSESTree.Node): boolean {
  const params = parametersOf(fn);
  return params[0] === name && (params.length === 4 || (name.type === AST_NODE_TYPES.Identifier && /^e(?:rr(?:or)?)?$/iu.test(name.name)));
}

/** `(err, req, res, next) => ...`: the first parameter of four is the error, not the request. */
function isErrorHandler({ defs: [def] }: Variable): boolean {
  return def?.type === 'Parameter' && isFunctionNode(def.node) && parametersOf(def.node).length === 4;
}

/** True for a listener of a server (`on('request', ...)`), or of a router that takes a path (`app.on('GET', '/', ...)`). */
function listensToRequests(fn: FunctionNode): boolean {
  const call = fn.parent;
  const event = call?.type === AST_NODE_TYPES.CallExpression ? call.arguments[0] : undefined;
  return (
    call?.type === AST_NODE_TYPES.CallExpression &&
    (call.arguments.length > 2 || (event?.type === AST_NODE_TYPES.Literal && (event.value === 'request' || event.value === 'fetch')))
  );
}

/**
 * The awaited call a binding is declared from, or the promise whose `then`
 * hands it over. A value waited for is an answer, not the incoming request,
 * unless it comes from the request itself (`await req.clone()`).
 */
function awaitedSource(variable: Variable): TSESTree.Node | null {
  const def = variable.defs[0];
  if (def?.type === 'Variable' && def.node.id === def.name && def.node.init !== null) {
    const { init } = def.node;
    const call = unwrap(init);
    return init.type === AST_NODE_TYPES.AwaitExpression && call.type === AST_NODE_TYPES.CallExpression && !isRequestCopy(call) ? call : null;
  }
  if (def?.type !== 'Parameter' || !isFunctionNode(def.node) || parametersOf(def.node)[0] !== def.name) {
    return null;
  }
  const call = def.node.parent;
  const callee = call?.type === AST_NODE_TYPES.CallExpression && call.arguments[0] === def.node ? unwrap(call.callee) : null;
  return callee?.type === AST_NODE_TYPES.MemberExpression && memberKey(callee) === 'then' ? unwrap(callee.object) : null;
}

/** `req.clone()`, `ctx.request.clone()`. */
function isRequestCopy(call: TSESTree.CallExpression): boolean {
  const callee = unwrap(call.callee);
  return callee.type === AST_NODE_TYPES.MemberExpression && SAME_REQUEST.has(memberKey(callee) ?? '');
}

/** True for `exports` and `module.exports`. */
function isModuleExports(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name === 'exports';
  }
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    node.object.name === 'module' &&
    memberKey(node) === 'exports'
  );
}

/** The class or the object literal whose method holds `this`. */
export function ownerOfThis(node: TSESTree.Node): TSESTree.Node | null {
  for (let current: TSESTree.Node | undefined = node.parent; current != null; current = current.parent) {
    if (current.type === AST_NODE_TYPES.ClassBody) {
      return current.parent;
    }
    if (current.type === AST_NODE_TYPES.FunctionDeclaration || current.type === AST_NODE_TYPES.FunctionExpression) {
      const holder = current.parent;
      if (holder.type === AST_NODE_TYPES.Property) {
        return holder.parent;
      }
      if (holder.type !== AST_NODE_TYPES.MethodDefinition && holder.type !== AST_NODE_TYPES.PropertyDefinition) {
        return null;
      }
    }
  }
  return null;
}
