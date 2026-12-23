import { enclosingFunction, type FunctionNode, isFunctionNode, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { isPartOfRequest } from './raw-evidence';
import {
  comparesElements,
  DETACHED_RESULT_METHODS,
  isBuiltInHolder,
  MUTATING_METHODS,
  onlyReadsArguments,
  peelChain,
} from './reading-calls';
import { isInside, type Lasting, lastsPastCall, longer, promiseCallOf } from './run-order';
import { isWriteTarget, readShadowedByWith } from './utils';
import {
  ELEMENT_CALLBACKS,
  isConstBinding,
  isGlobal,
  isReachableElsewhere,
  isResponseObject,
  isScriptGlobal,
  localFunction,
  MAX_FLOW_DEPTH,
  memberKey,
  namesEval,
  parametersOf,
  promiseResolveArgument,
  propertyKey,
  readsArguments,
} from './value-flow';

/*
 * Every place that can change a value in place, once it is held by a binding:
 * a write to a part of it (`x[0] = y`, `x.push(y)`), and a call that hands it
 * to code this file does not show (`mutate(x)`).
 *
 * The walk starts at each read of the binding and moves outward, carrying the
 * keys from the object at hand down to the value: `{ v: x }` adds a key,
 * `box.v` takes it off again. An empty path is the value itself or a part of
 * it. A copy into another binding is followed to every read of that binding.
 *
 * A call is a change unless it is known to only read (see `onlyReadsArguments`)
 * or it calls a function of this file whose parameter, walked the same way,
 * is never changed. A change inside such a function that runs after the call
 * is over (`setTimeout(() => p.push(y))`) is marked as deferred, and one that
 * stands outside of it (`last.push(y)` after `last = p`) is kept as a change
 * of its own.
 *
 * A value stored in an object (`form.next = x`) is followed through every name
 * of that object the file shows. When the object came from somewhere else (a
 * parameter, an import), whoever holds it can change the value at any time, so
 * the store is a deferred change. So is every other place that gives the value
 * a new holder the walk does not follow. Storing it on the request, the
 * response, `this` or an undeclared global (`req.session.next = x`) is not a
 * change, and is not followed.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type Reference = TSESLint.Scope.Reference;
type Call = TSESTree.CallExpression | TSESTree.NewExpression;

/**
 * Where a value sits in an object that holds it. A number is a place in an array: {@link ANY_INDEX}, or the index in
 * an array literal that is taken apart where it stands.
 */
type HolderPath = readonly (string | number | null)[];

export interface HandOffs {
  /** The nodes that can change the value, each with how long the change may still come after the node has run. */
  readonly changes: ReadonlyMap<TSESTree.Node, Lasting>;
  /** For a parameter: where the value sits in what its function returns. */
  readonly returned: readonly HolderPath[];
}

interface WalkOptions {
  /**
   * For a request object: a call that is handed an object still holding the
   * value (`track(req)`, `save(req.body)`) is not a change. Every handler hands
   * those on, so counting them would say nothing.
   */
  readonly exact: boolean;
  /** The function whose parameter is walked, when it is one. */
  readonly helper: FunctionNode | null;
  /** How many helpers call each other to get here. */
  readonly nesting: number;
}

/** A longer chain of helpers counts as a change; it also bounds the recursion. */
const MAX_NESTING = 64;
/** More paths than this into or out of one helper, or to one holder, count as a change: each level of a chain can double them. */
const MAX_PATHS = 64;

/** Some place in an array. Which one is not kept: `l.shift()` or `l.sort()`, through any name, moves the elements. */
const ANY_INDEX = -1;

/** Array methods that return one element. */
const ELEMENT_METHODS: ReadonlySet<string> = new Set(['at', 'pop', 'shift', 'find', 'findLast']);
/** Array methods that return an array of the same elements. */
const LIST_METHODS: ReadonlySet<string> = new Set([
  'slice',
  'concat',
  'filter',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
  'toSorted',
  'toReversed',
  'toSpliced',
  'with',
]);
/** Methods of a list that hold the value which return a number, a boolean or text. */
const PLAIN_RESULT_METHODS: ReadonlySet<string> = new Set([
  'push',
  'unshift',
  'join',
  'includes',
  'indexOf',
  'lastIndexOf',
  'findIndex',
  'findLastIndex',
  'some',
  'every',
  'forEach',
  'toString',
  'hasOwnProperty',
]);

/** Path of the elements of a list: under some index, then the rest of the way. */
function inList(path: HolderPath): HolderPath {
  return [ANY_INDEX, ...path.slice(1)];
}

/** The path in a plain object the entries were copied to (`{ ...list }`), which has no array methods. */
function inObject(path: HolderPath): HolderPath {
  const [first = null, ...rest] = path;
  return [typeof first === 'number' ? (first === ANY_INDEX ? null : String(first)) : first, ...rest];
}

function isIndex(key: string): boolean {
  return /^\d+$/u.test(key);
}

/** `path` below `key`, or null when the value is not there. The value itself (`[]`) has parts under every key. */
function pathUnder(path: HolderPath, key: string | null): HolderPath | null {
  const [first, ...rest] = path;
  if (first === undefined) {
    return key === 'length' ? null : path;
  }
  if (typeof first === 'number' && key !== null && !isIndex(key)) {
    return null;
  }
  return key === null || first === null || first === ANY_INDEX || String(first) === key ? rest : null;
}

/** True for a value in an array literal, or for the value itself: there the array methods are the built-in ones. */
function isInList(path: HolderPath): boolean {
  return path.length === 0 || typeof path[0] === 'number';
}

/** True for an array literal whose elements get their names on the spot: `const [a, b] = [x, y]`. */
function isTakenApart(list: TSESTree.ArrayExpression): boolean {
  const use = list.parent;
  return (
    (use.type === AST_NODE_TYPES.VariableDeclarator && use.id.type === AST_NODE_TYPES.ArrayPattern) ||
    (use.type === AST_NODE_TYPES.AssignmentExpression &&
      use.left.type === AST_NODE_TYPES.ArrayPattern &&
      use.parent.type === AST_NODE_TYPES.ExpressionStatement)
  );
}

/** Parents that test, compare or drop the value, or name its type. */
const ONLY_LOOKED_AT: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.BinaryExpression,
  AST_NODE_TYPES.DoWhileStatement,
  AST_NODE_TYPES.ExpressionStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.IfStatement,
  AST_NODE_TYPES.ImportExpression,
  AST_NODE_TYPES.SwitchCase,
  AST_NODE_TYPES.SwitchStatement,
  AST_NODE_TYPES.TSQualifiedName,
  AST_NODE_TYPES.TSTypePredicate,
  AST_NODE_TYPES.TSTypeQuery,
  AST_NODE_TYPES.UnaryExpression,
  AST_NODE_TYPES.UpdateExpression,
  AST_NODE_TYPES.WhileStatement,
]);

/** True for `name = value` and `const pattern = value`, where all of `value` goes to the left side. */
function isPlainWrite(reference: Reference): reference is Reference & { readonly writeExpr: TSESTree.Node } {
  const written = reference.writeExpr?.parent;
  return (
    (written?.type === AST_NODE_TYPES.VariableDeclarator && written.init === reference.writeExpr) ||
    (written?.type === AST_NODE_TYPES.AssignmentExpression && written.left === reference.identifier)
  );
}

/** `new URL(base)`, `new Error(text)`: an object of its own that keeps no other name. */
function isNewBuiltIn(call: Call, sourceCode: SourceCode): boolean {
  return (
    call.type === AST_NODE_TYPES.NewExpression &&
    call.callee.type === AST_NODE_TYPES.Identifier &&
    isGlobal(call.callee, call.callee.name, sourceCode)
  );
}

/** The keys a pattern reads on the way down to `name`, or null for a default or a rest element. */
function wayInto(pattern: TSESTree.Node, name: TSESTree.Node): HolderPath | null {
  const way: (string | null)[] = [];
  for (let current = name; current !== pattern; ) {
    const parent = current.parent;
    if (parent?.type === AST_NODE_TYPES.Property) {
      way.unshift(propertyKey(parent));
    } else if (parent?.type === AST_NODE_TYPES.ArrayPattern) {
      way.unshift(null);
    } else if (parent?.type !== AST_NODE_TYPES.ObjectPattern) {
      return null;
    }
    current = parent;
  }
  return way;
}

/** The names a pattern gives the value to, or null when it stores it anywhere else. */
function boundNames(
  target: TSESTree.Node,
  path: HolderPath,
): { readonly name: TSESTree.Identifier; readonly path: HolderPath }[] | null {
  switch (target.type) {
    case AST_NODE_TYPES.Identifier:
      return [{ name: target, path }];
    case AST_NODE_TYPES.AssignmentPattern:
      return boundNames(target.left, path);
    case AST_NODE_TYPES.ObjectPattern:
      return allNames(
        target.properties.map((property) => {
          if (property.type === AST_NODE_TYPES.RestElement) {
            return boundNames(property.argument, inObject(path));
          }
          const inner = pathUnder(path, propertyKey(property));
          return inner === null ? [] : boundNames(property.value, inner);
        }),
      );
    case AST_NODE_TYPES.ArrayPattern:
      return allNames(
        target.elements.map((element, index) => {
          if (element === null) {
            return [];
          }
          if (element.type === AST_NODE_TYPES.RestElement) {
            return boundNames(element.argument, inList(path));
          }
          const inner = pathUnder(path, String(index));
          return inner === null ? [] : boundNames(element, inner);
        }),
      );
    default:
      return null;
  }
}

function allNames<T>(parts: readonly (readonly T[] | null)[]): T[] | null {
  return parts.some((part) => part === null) ? null : parts.flatMap((part) => part ?? []);
}

/** The references of one binding, grouped by the first two keys read off it. */
interface ReferenceIndex {
  readonly all: readonly Reference[];
  /** References whose first or second key is not fixed, by the first key; `''` when that is not fixed either, or is a method called. */
  readonly open: ReadonlyMap<string, readonly Reference[]>;
  readonly byKeys: ReadonlyMap<string, readonly Reference[]>;
  readonly byFirstKey: ReadonlyMap<string, readonly Reference[]>;
}

const REFERENCE_INDEX = new WeakMap<Variable, ReferenceIndex>();

/** True for `form.fill` in `form.fill()`: a method reaches every member of its object, whatever its own name. */
function mayBeCalled(member: TSESTree.MemberExpression): boolean {
  const use = member.parent;
  return use.type === AST_NODE_TYPES.CallExpression ? use.callee === member : peelChain(use) === member;
}

function referenceIndex(variable: Variable): ReferenceIndex {
  const known = REFERENCE_INDEX.get(variable);
  if (known !== undefined) {
    return known;
  }
  const open = new Map<string, Reference[]>();
  const byKeys = new Map<string, Reference[]>();
  const byFirstKey = new Map<string, Reference[]>();
  const put = (group: Map<string, Reference[]>, key: string, reference: Reference): void => {
    const list = group.get(key);
    if (list === undefined) {
      group.set(key, [reference]);
    } else {
      list.push(reference);
    }
  };
  for (const reference of variable.references) {
    const first = reference.identifier.parent;
    const firstKey =
      first?.type === AST_NODE_TYPES.MemberExpression && first.object === reference.identifier && !mayBeCalled(first)
        ? memberKey(first)
        : null;
    const second = firstKey === null ? undefined : first?.parent;
    const secondKey =
      second?.type === AST_NODE_TYPES.MemberExpression && second.object === first ? memberKey(second) : null;
    if (secondKey === null) {
      put(open, firstKey ?? '', reference);
    } else {
      put(byKeys, JSON.stringify([firstKey, secondKey]), reference);
    }
    if (firstKey !== null) {
      put(byFirstKey, firstKey, reference);
    }
  }
  const index = { all: variable.references, open, byKeys, byFirstKey };
  REFERENCE_INDEX.set(variable, index);
  return index;
}

/**
 * The references that can lead to the value at `path`. A handler that reads
 * many fields of one request (`req.query.a`, `req.query.b`, ...) asks once per
 * field, so the references that read another field are left out by key.
 */
function referencesTo(variable: Variable, path: HolderPath): readonly Reference[] {
  const [first, second] = path;
  const { all, open, byKeys, byFirstKey } = referenceIndex(variable);
  if (typeof first !== 'string') {
    return all;
  }
  if (typeof second !== 'string') {
    return [...(open.get('') ?? []), ...(byFirstKey.get(first) ?? [])];
  }
  return [
    ...(open.get('') ?? []),
    ...(open.get(first) ?? []),
    ...(byKeys.get(JSON.stringify([first, second])) ?? []),
  ];
}

/** The call whose result is what `fn` returns: `(() => x)()`, `found.then(() => x)`. */
function callThatTakesResult(fn: FunctionNode): Call | null {
  let callee: TSESTree.Node = fn;
  while (callee.parent !== undefined && peelChain(callee.parent) === fn) {
    callee = callee.parent;
  }
  const call = callee.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression || fn.generator) {
    return null;
  }
  if (call.callee === callee) {
    return call;
  }
  return promiseCallOf(fn);
}

const HAND_OFFS = new WeakMap<Variable, Map<string, HandOffs | 'open'>>();

/**
 * Every place that can change the value `variable` holds at `path`. The answer
 * does not depend on where the value is used, so it is kept per binding and
 * path; a chain of helpers that each call the next twice stays linear.
 */
export function handOffs(
  variable: Variable,
  path: HolderPath,
  sourceCode: SourceCode,
  { exact = false, helper = null, nesting = 0 }: Partial<WalkOptions> = {},
): HandOffs {
  let known = HAND_OFFS.get(variable);
  if (known === undefined) {
    known = new Map();
    HAND_OFFS.set(variable, known);
  }
  const key = JSON.stringify([path, exact, helper !== null]);
  const cached = known.get(key);
  if (cached !== undefined && cached !== 'open') {
    return cached;
  }
  // A helper that reaches itself is not followed round: the inner call counts as a change, at any time.
  if (cached === 'open' || nesting > MAX_NESTING || (helper !== null && known.size >= MAX_PATHS)) {
    return { changes: new Map([[variable.scope.block, true]]), returned: [] };
  }
  known.set(key, 'open');
  const result = new HandOffWalk(variable, sourceCode, { exact, helper, nesting }).run(path);
  known.set(key, result);
  return result;
}

class HandOffWalk {
  /** Keyed by the path as text: helpers that each return the next one twice would double the list at every step. */
  private readonly returned = new Map<string, HolderPath>();
  private readonly seen = new Map<Variable | TSESTree.Node, Set<string>>();
  /** The paths each binding was given the value at by a store, so that names of one object that lead to each other end. */
  private readonly stored = new Map<Variable, Set<string>>();
  /** Takes over from an `exact` walk where it reaches the value: from there on every call counts. */
  private readonly valueWalk: HandOffWalk | null;

  constructor(
    private readonly start: Variable,
    private readonly sourceCode: SourceCode,
    private readonly options: WalkOptions,
    private readonly changes = new Map<TSESTree.Node, Lasting>(),
    /** Callbacks run by the call they are passed to, with what to do with the value they return. */
    private readonly callbacks = new Map<TSESTree.Node, (path: HolderPath) => void>(),
  ) {
    this.valueWalk = options.exact
      ? new HandOffWalk(start, sourceCode, { ...options, exact: false }, changes, callbacks)
      : null;
  }

  run(path: HolderPath): HandOffs {
    this.followBinding(this.start, path, this.start.scope.block);
    return { changes: this.changes, returned: [...this.returned.values()] };
  }

  private addChange(node: TSESTree.Node, lasting: Lasting = false): void {
    this.changes.set(node, longer(lasting, this.changes.get(node) ?? false));
  }

  /** False when the walk was at `place` with this path before, or cannot go there: then `at` is a change. */
  private enters(place: Variable | TSESTree.Node, path: HolderPath, at: TSESTree.Node): boolean {
    const key = JSON.stringify(path);
    const seen = this.seen.get(place) ?? new Set<string>();
    if (seen.has(key)) {
      return false;
    }
    if (path.length > MAX_FLOW_DEPTH || seen.size >= MAX_PATHS) {
      this.addChange(at, true);
      return false;
    }
    this.seen.set(place, seen.add(key));
    return true;
  }

  /** Follows the result of a call that holds the value at `path`. */
  private followResult(call: Call, path: HolderPath): void {
    if (this.enters(call, path, call)) {
      this.follow(call, path);
    }
  }

  /** Follows every read of a binding that holds the value at `path`; `at` is where it was given it. */
  private followBinding(variable: Variable, path: HolderPath, at: TSESTree.Node): void {
    if (!this.enters(variable, path, at)) {
      return;
    }
    for (const reference of referencesTo(variable, path)) {
      if (reference.isRead()) {
        this.follow(reference.identifier, path);
      }
    }
  }

  /** Follows the value into the names a pattern or plain target declares or assigns. */
  private followTarget(target: TSESTree.Node, path: HolderPath, at: TSESTree.Node): void {
    const names = boundNames(target, path);
    if (names === null) {
      this.addChange(at, true);
      return;
    }
    for (const { name, path: inner } of names) {
      const variable = variableOf(name, this.sourceCode);
      if (variable === null) {
        this.addChange(at, true);
      } else {
        this.followBinding(variable, inner, at);
      }
    }
  }

  /** Follows the value from `node`, an expression that holds it at `path`, to what is done with it there. */
  private follow(node: TSESTree.Node, path: HolderPath): void {
    if (this.valueWalk !== null && path.length === 0) {
      this.valueWalk.follow(node, path);
      return;
    }
    const parent = node.parent;
    switch (parent?.type) {
      case AST_NODE_TYPES.TSAsExpression:
      case AST_NODE_TYPES.TSNonNullExpression:
      case AST_NODE_TYPES.TSSatisfiesExpression:
      case AST_NODE_TYPES.TSTypeAssertion:
      case AST_NODE_TYPES.ChainExpression:
      case AST_NODE_TYPES.AwaitExpression:
        this.follow(parent, path);
        return;
      case AST_NODE_TYPES.LogicalExpression:
        // `x && y` is `x` only when `x` is falsy, and then it holds nothing.
        if (parent.operator !== '&&' || parent.right === node) {
          this.follow(parent, path);
        }
        return;
      case AST_NODE_TYPES.ConditionalExpression:
        if (parent.test !== node) {
          this.follow(parent, path);
        }
        return;
      case AST_NODE_TYPES.SequenceExpression:
        if (parent.expressions.at(-1) === node) {
          this.follow(parent, path);
        }
        return;
      case AST_NODE_TYPES.MemberExpression:
        if (parent.object === node) {
          this.followMember(parent, path);
        }
        return;
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        if (parent.callee !== node) {
          this.followArgument(node, parent, path);
        }
        return;
      case AST_NODE_TYPES.SpreadElement:
        this.followSpread(parent, path);
        return;
      case AST_NODE_TYPES.Property:
        if (parent.value === node && parent.parent.type === AST_NODE_TYPES.ObjectExpression) {
          this.follow(parent.parent, [propertyKey(parent), ...path]);
        }
        return;
      case AST_NODE_TYPES.ArrayExpression: {
        const index = parent.elements.indexOf(node as TSESTree.Expression);
        const shifted = parent.elements.slice(0, index).some((element) => element?.type === AST_NODE_TYPES.SpreadElement);
        this.follow(parent, [shifted || !isTakenApart(parent) ? ANY_INDEX : index, ...path]);
        return;
      }
      case AST_NODE_TYPES.AssignmentPattern:
        // `const { to = x } = options`, `(p = x) => ...`: the name may hold the value from there on.
        if (parent.right === node) {
          this.followTarget(parent.left, path, parent);
        }
        return;
      case AST_NODE_TYPES.VariableDeclarator:
        if (parent.init === node) {
          this.followTarget(parent.id, path, parent);
        }
        return;
      case AST_NODE_TYPES.AssignmentExpression:
        if (parent.right === node) {
          this.followAssignment(parent, path);
        }
        return;
      case AST_NODE_TYPES.ForOfStatement: {
        const element = parent.right === node ? pathUnder(path, null) : null;
        const [declared] = parent.left.type === AST_NODE_TYPES.VariableDeclaration ? parent.left.declarations : [];
        if (element !== null) {
          this.followTarget(declared?.id ?? parent.left, element, parent.left);
        }
        return;
      }
      case AST_NODE_TYPES.ReturnStatement:
        this.leaveFunction(node, path);
        return;
      case AST_NODE_TYPES.ArrowFunctionExpression:
        if (parent.body === node) {
          this.leaveFunction(node, path);
        }
        return;
      case AST_NODE_TYPES.TemplateLiteral:
        // A tag receives the value itself; a plain template only its text.
        if (parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression) {
          this.addChange(parent.parent);
        }
        return;
      case AST_NODE_TYPES.WithStatement:
        // The body names the parts of the object without a reference to it.
        if (parent.object === node && !this.isAboveValue) {
          this.addChange(parent);
        }
        return;
      default:
        // Anywhere else the value gets a holder the walk does not follow, which can change it at any
        // time later: `yield x`, `throw x`, a class field, a component (`<Item value={x} />`), an export.
        if (parent !== undefined && !this.isAboveValue && !ONLY_LOOKED_AT.has(parent.type)) {
          this.addChange(parent, true);
        }
    }
  }

  /** True while the walk is still on a request object, or a part of it above the value. */
  private get isAboveValue(): boolean {
    return this.valueWalk !== null;
  }

  private followMember(member: TSESTree.MemberExpression, path: HolderPath): void {
    let outer: TSESTree.Node = member;
    while (outer.parent !== undefined && peelChain(outer.parent) === member) {
      outer = outer.parent;
    }
    const use = outer.parent as TSESTree.Node;
    const key = memberKey(member);
    if (isWriteTarget(outer, use)) {
      // With keys left, the write gives the holder another value and leaves this one alone.
      if (path.length === 0) {
        this.addChange(use);
      }
      return;
    }
    // Read in any way, not only called: `x.push.call(x, y)`, `const add = x.push`.
    const isCalled = use.type === AST_NODE_TYPES.CallExpression && use.callee === outer;
    if (path.length === 0 && key !== null && MUTATING_METHODS.has(key)) {
      this.addChange(member, !isCalled);
      return;
    }
    if (isCalled) {
      this.followMethod(use, key, path);
      return;
    }
    const inner = pathUnder(path, key);
    if (inner !== null) {
      this.follow(outer, inner);
    }
  }

  /** A method called on the value (`path` empty) or on an object that holds it. */
  private followMethod(call: TSESTree.CallExpression, method: string | null, path: HolderPath): void {
    if (method === null) {
      this.addChange(call);
      return;
    }
    if (this.isAboveValue) {
      // `req.get(name)`: a method of the request object.
      return;
    }
    if (path.length === 0 && method !== 'slice' && DETACHED_RESULT_METHODS.has(method)) {
      return;
    }
    if (method === 'then' || method === 'catch' || method === 'finally') {
      this.followCallback(call, method === 'then' ? [path] : [], (returned) => this.followResult(call, returned));
      if (method !== 'then') {
        this.followResult(call, path);
      }
      return;
    }
    if (!isInList(path)) {
      // A method of the holder's own can reach the value through `this`, whatever its name.
      this.addChange(call);
      return;
    }
    const element = pathUnder(path, null) ?? path;
    if (ELEMENT_CALLBACKS.has(method)) {
      this.followCallback(call, [element, null, path], (returned) => {
        if (method === 'map' || method === 'flatMap') {
          this.followResult(call, [ANY_INDEX, ...returned]);
        }
      });
    } else if (method === 'sort' || method === 'toSorted') {
      this.followCallback(call, [element, element], () => undefined);
    } else if (call.arguments.some((argument) => isFunctionNode(argument))) {
      // `reduce` and the like hand the elements to a callback in an order of their own.
      this.addChange(call);
      return;
    }
    if (method === 'map' || method === 'flatMap') {
      return;
    }
    if (ELEMENT_METHODS.has(method)) {
      this.followResult(call, path.slice(1));
    } else if (LIST_METHODS.has(method)) {
      this.followResult(call, inList(path));
    } else if (!PLAIN_RESULT_METHODS.has(method)) {
      if (path.length === 0) {
        this.followResult(call, path);
      } else {
        this.addChange(call);
      }
    }
  }

  /**
   * Follows the value into the parameters of a callback the call runs.
   * `received` is the path of the value in each argument the callback gets,
   * null for one that does not hold it.
   */
  private followCallback(
    call: TSESTree.CallExpression,
    received: readonly (HolderPath | null)[],
    onReturn: (path: HolderPath) => void,
  ): void {
    const [callback] = call.arguments;
    if (callback === undefined || received.length === 0) {
      return;
    }
    if (callback.type === AST_NODE_TYPES.Identifier) {
      // `x.map(String)` reads the elements; any other name is a function not followed here.
      const reads = ['String', 'Number', 'Boolean', 'encodeURIComponent'].some((name) =>
        isGlobal(callback, name, this.sourceCode),
      );
      if (!reads) {
        this.addChange(call);
      }
      return;
    }
    if (
      (callback.type !== AST_NODE_TYPES.ArrowFunctionExpression && callback.type !== AST_NODE_TYPES.FunctionExpression) ||
      readsArguments(callback, this.sourceCode) ||
      callback.params.some((param) => param.type === AST_NODE_TYPES.RestElement)
    ) {
      this.addChange(call);
      return;
    }
    this.callbacks.set(callback, onReturn);
    for (const [index, param] of parametersOf(callback).entries()) {
      const path = received[index];
      if (path != null) {
        this.followTarget(param, path, call);
      }
    }
  }

  private followArgument(argument: TSESTree.Node, call: Call, path: HolderPath): void {
    if (this.isAboveValue) {
      return;
    }
    const callee = peelChain(call.callee);
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const method = memberKey(callee);
      // The same object comes back.
      if (
        (method === 'freeze' && isGlobal(callee.object, 'Object', this.sourceCode) && call.arguments[0] === argument) ||
        promiseResolveArgument(call, this.sourceCode) === argument
      ) {
        this.followResult(call, path);
        return;
      }
      if (method === 'push' || method === 'unshift') {
        if (!this.storeInList(callee.object, call, path)) {
          this.addChange(call, true);
        }
        return;
      }
      if ((method === 'set' || method === 'add') && isBuiltInHolder(callee.object, this.sourceCode)) {
        this.addChange(call, !this.isOnlyAsked(peelChain(callee.object)));
        return;
      }
      if (comparesElements(call, this.sourceCode)) {
        return;
      }
      if (method === 'concat' && peelChain(callee.object).type === AST_NODE_TYPES.ArrayExpression) {
        // `[].concat(x)` copies the elements of a list and keeps anything else whole.
        if (typeof path[0] === 'number') {
          this.followResult(call, inList(path));
        }
        this.followResult(call, [ANY_INDEX, ...path]);
        return;
      }
    }
    if (onlyReadsArguments(call, path.length === 0, this.sourceCode)) {
      return;
    }
    if (!this.followLocalCall(argument, call, path)) {
      this.addChange(call);
    }
  }

  /** True for a binding that never holds anything but an array literal. */
  private isListBinding(variable: Variable): boolean {
    const def = variable.defs[0];
    return (
      variable.defs.length === 1 &&
      def?.type === 'Variable' &&
      def.node.id.type === AST_NODE_TYPES.Identifier &&
      def.node.init !== null &&
      variable.references.every(
        (reference) =>
          !reference.isWrite() ||
          (isPlainWrite(reference) && peelChain(reference.writeExpr).type === AST_NODE_TYPES.ArrayExpression),
      )
    );
  }

  /** True for a `Set` or `Map` whose entries are never read back, only counted, tested and removed. */
  private isOnlyAsked(holder: TSESTree.Node): boolean {
    const variable = holder.type === AST_NODE_TYPES.Identifier ? variableOf(holder, this.sourceCode) : null;
    return (
      variable !== null &&
      !isReachableElsewhere(variable) &&
      variable.references.every(({ identifier, init }) => {
        const use = identifier.parent;
        return (
          init === true ||
          (use.type === AST_NODE_TYPES.MemberExpression &&
            use.object === identifier &&
            ['has', 'add', 'set', 'delete', 'clear', 'size'].includes(memberKey(use) ?? ''))
        );
      })
    );
  }

  /** `list.push(x)` on a list this file declares: the list holds the value from there on. */
  private storeInList(receiver: TSESTree.Node, call: Call, path: HolderPath): boolean {
    const name = peelChain(receiver);
    const variable = name.type === AST_NODE_TYPES.Identifier ? variableOf(name, this.sourceCode) : null;
    if (variable === null || !this.isListBinding(variable)) {
      return false;
    }
    if (isReachableElsewhere(variable)) {
      this.addChange(call, true);
    }
    this.followBinding(variable, [ANY_INDEX, ...path], call);
    return true;
  }

  /**
   * A call of a function of this file: a change when its parameter is changed
   * inside, and the value goes on from what the function returns. False when
   * the function cannot be followed.
   */
  private followLocalCall(argument: TSESTree.Node, call: Call, path: HolderPath): boolean {
    const fn = call.type === AST_NODE_TYPES.CallExpression ? localFunction(call.callee, this.sourceCode) : null;
    if (fn === null || this.mayBeReplaced(call.callee)) {
      return false;
    }
    if (fn.generator) {
      // Its body runs when the caller asks for the next value.
      this.addChange(call, true);
      return true;
    }
    const index = call.arguments.indexOf(argument as TSESTree.CallExpressionArgument);
    const scope = this.sourceCode.scopeManager?.acquire(fn);
    if (
      readsArguments(fn, this.sourceCode) ||
      scope == null ||
      namesEval(scope) ||
      call.arguments.slice(0, index).some((before) => before.type === AST_NODE_TYPES.SpreadElement) ||
      fn.params.some((param) => param.type === AST_NODE_TYPES.RestElement)
    ) {
      return false;
    }
    const param = parametersOf(fn)[index];
    const names = param === undefined ? [] : boundNames(param, path);
    if (names === null) {
      return false;
    }
    const declared = this.sourceCode.getDeclaredVariables(fn);
    for (const { name, path: inner } of names) {
      const variable = declared.find((candidate) => candidate.name === name.name);
      if (variable === undefined) {
        return false;
      }
      const inside = handOffs(variable, inner, this.sourceCode, { helper: fn, nesting: this.options.nesting + 1 });
      for (const [change, lasting] of inside.changes) {
        if (isInside(change, fn)) {
          this.addChange(call, lastsPastCall(change, lasting, fn, call, this.options.helper !== null, this.sourceCode));
        } else {
          this.addChange(change, lasting);
        }
      }
      for (const returned of inside.returned) {
        this.followResult(call, returned);
      }
    }
    return true;
  }

  /** True when another script, or the object of a `with`, may put another function under the name. */
  private mayBeReplaced(callee: TSESTree.Node): boolean {
    const name = peelChain(callee);
    const variable = name.type === AST_NODE_TYPES.Identifier ? variableOf(name, this.sourceCode) : null;
    return (
      variable !== null &&
      ((isScriptGlobal(variable) && !isConstBinding(variable)) || readShadowedByWith(name, this.sourceCode))
    );
  }

  private followSpread(spread: TSESTree.SpreadElement, path: HolderPath): void {
    const target = spread.parent;
    if (target.type === AST_NODE_TYPES.ArrayExpression) {
      this.follow(target, inList(path));
    } else if (target.type === AST_NODE_TYPES.ObjectExpression) {
      this.follow(target, inObject(path));
    } else if (
      (target.type === AST_NODE_TYPES.CallExpression || target.type === AST_NODE_TYPES.NewExpression) &&
      !this.isAboveValue &&
      !onlyReadsArguments(target, path.length <= 1, this.sourceCode)
    ) {
      this.addChange(target);
    }
  }

  private followAssignment(assignment: TSESTree.AssignmentExpression, path: HolderPath): void {
    if (!['=', '||=', '??=', '&&='].includes(assignment.operator)) {
      return;
    }
    const target = peelChain(assignment.left);
    if (target.type === AST_NODE_TYPES.MemberExpression) {
      this.store(target, path, assignment);
    } else {
      this.followTarget(target, path, assignment);
    }
    if (assignment.parent.type !== AST_NODE_TYPES.ExpressionStatement) {
      this.follow(assignment, path);
    }
  }

  /**
   * The value is stored at `path` of the object `node` stands for: follows the
   * names of that object, back to where it was made. When that is out of
   * sight, someone else holds the object, and the store at `at` is a change.
   */
  private store(node: TSESTree.Node, path: HolderPath, at: TSESTree.Node): void {
    const object = peelChain(node);
    switch (object.type) {
      case AST_NODE_TYPES.Identifier: {
        const variable = variableOf(object, this.sourceCode);
        if (variable !== null && variable.defs.length > 0 && !this.leadsToRequest(object)) {
          this.storeInBinding(variable, path, at);
        }
        return;
      }
      case AST_NODE_TYPES.MemberExpression: {
        const key = memberKey(object);
        const root = peelChain(object.object);
        const variable = root.type === AST_NODE_TYPES.Identifier ? variableOf(root, this.sourceCode) : null;
        const isList = variable !== null && this.isListBinding(variable);
        // An index is kept as an unknown key: the elements may move, and the object may not be an array.
        this.store(root, [isList ? ANY_INDEX : key !== null && isIndex(key) ? null : key, ...path], at);
        return;
      }
      case AST_NODE_TYPES.AssignmentExpression:
        if (object.operator === '=' && peelChain(object.left).type !== AST_NODE_TYPES.ObjectPattern) {
          this.store(object.left, path, at);
          this.store(object.right, path, at);
        } else {
          this.addChange(at, true);
        }
        return;
      case AST_NODE_TYPES.LogicalExpression:
        this.store(object.left, path, at);
        this.store(object.right, path, at);
        return;
      case AST_NODE_TYPES.ConditionalExpression:
        this.store(object.consequent, path, at);
        this.store(object.alternate, path, at);
        return;
      case AST_NODE_TYPES.ObjectExpression:
      case AST_NODE_TYPES.ArrayExpression:
        this.storeInParts(object, path, at);
        return;
      case AST_NODE_TYPES.Literal:
      case AST_NODE_TYPES.ThisExpression:
        return;
      case AST_NODE_TYPES.AwaitExpression:
        this.store(object.argument, path, at);
        return;
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        // An object from code this file does not show: as with an unknown call that is handed the
        // value, only a store after the check counts. A function of the file may keep the object.
        if (!isNewBuiltIn(object, this.sourceCode) && !isPartOfRequest(object, this.sourceCode)) {
          this.addChange(at, localFunction(object.callee, this.sourceCode) !== null);
        }
        return;
      default:
        this.addChange(at, true);
    }
  }

  /** `const form = { fields }; form.fields.next = x`: the part the value is stored under may have a name of its own. */
  private storeInParts(
    literal: TSESTree.ObjectExpression | TSESTree.ArrayExpression,
    path: HolderPath,
    at: TSESTree.Node,
  ): void {
    const [key, ...rest] = path;
    if (key === undefined || rest.length === 0) {
      return;
    }
    const parts: readonly (TSESTree.Node | null)[] =
      literal.type === AST_NODE_TYPES.ArrayExpression ? literal.elements : literal.properties;
    for (const part of parts) {
      if (part?.type === AST_NODE_TYPES.SpreadElement) {
        this.addChange(at, true);
      } else if (part?.type !== AST_NODE_TYPES.Property) {
        if (part !== null) {
          this.storeInPart(part as TSESTree.Node, rest, at);
        }
      } else if (key === null || propertyKey(part) === null || propertyKey(part) === String(key)) {
        this.storeInPart(part.value, rest, at);
      }
    }
  }

  private storeInPart(part: TSESTree.Node, path: HolderPath, at: TSESTree.Node): void {
    // A function, a class or text in the literal has no name the value could be reached by.
    if (!isFunctionNode(part) && part.type !== AST_NODE_TYPES.TemplateLiteral) {
      this.store(part, path, at);
    }
  }

  private storeInBinding(variable: Variable, path: HolderPath, at: TSESTree.Node): void {
    const key = JSON.stringify(path);
    const stored = this.stored.get(variable) ?? new Set<string>();
    if (stored.has(key)) {
      return;
    }
    this.stored.set(variable, stored.add(key));
    this.followBinding(variable, path, at);
    const [def] = variable.defs;
    if (def?.type !== 'Variable' || variable.defs.length > 1 || isReachableElsewhere(variable)) {
      this.addChange(at, true);
      return;
    }
    for (const reference of variable.references) {
      if (!reference.isWrite()) {
        continue;
      }
      const way = isPlainWrite(reference)
        ? wayInto(reference.init === true ? def.node.id : reference.identifier, reference.identifier)
        : null;
      if (way === null) {
        this.addChange(at, true);
      } else {
        this.store(reference.writeExpr as TSESTree.Node, [...way, ...path], at);
      }
    }
  }

  /** True for the request or response a handler is given, or a part of it under any name (`const { session } = req`). */
  private leadsToRequest(node: TSESTree.Node, depth = 0): boolean {
    const object = peelChain(node);
    if (object.type === AST_NODE_TYPES.MemberExpression) {
      return this.leadsToRequest(object.object, depth);
    }
    const variable = object.type === AST_NODE_TYPES.Identifier ? variableOf(object, this.sourceCode) : null;
    const [def] = variable?.defs ?? [];
    if (object.type !== AST_NODE_TYPES.Identifier || variable === null || def === undefined || depth > MAX_FLOW_DEPTH) {
      return false;
    }
    if (def.type === 'Parameter') {
      return isResponseObject(object, this.sourceCode) || isPartOfRequest(object, this.sourceCode);
    }
    return isConstBinding(variable) && def.type === 'Variable' && def.node.init !== null
      ? this.leadsToRequest(def.node.init, depth + 1)
      : false;
  }

  /**
   * The value is returned. From the function that owns the binding it is out of
   * reach by then; from a followed callback or helper, a function called on the
   * spot or a promise callback it goes on in the call; from any other nested
   * function it goes to whoever calls that, at any time.
   */
  private leaveFunction(node: TSESTree.Node, path: HolderPath): void {
    const fn = enclosingFunction(node);
    const onReturn = fn === null ? undefined : this.callbacks.get(fn);
    if (onReturn !== undefined) {
      onReturn(path);
    } else if (fn !== null && fn === this.options.helper) {
      const key = JSON.stringify(path);
      if (this.returned.size < MAX_PATHS || this.returned.has(key)) {
        this.returned.set(key, path);
      } else {
        this.addChange(node, true);
      }
    } else if (fn !== null && fn !== this.start.scope.variableScope.block && !this.isAboveValue) {
      const call = callThatTakesResult(fn);
      if (call === null) {
        this.addChange(node, true);
      } else {
        this.followResult(call, path);
      }
    }
  }
}
