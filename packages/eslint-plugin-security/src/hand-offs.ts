import { enclosingFunction, type FunctionNode, isFunctionNode, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import type { KeyPath } from './raw-evidence';
import { DETACHED_RESULT_METHODS, MUTATING_METHODS, onlyReadsArguments, peelChain } from './reading-calls';
import { isWriteTarget, readShadowedByWith } from './utils';
import {
  ELEMENT_CALLBACKS,
  isConstBinding,
  isGlobal,
  isScriptGlobal,
  localFunction,
  MAX_FLOW_DEPTH,
  memberKey,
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
 * is never changed. Storing the value on something that is not a local binding
 * (`req.session.next = x`) is not a change, and is not followed.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type Reference = TSESLint.Scope.Reference;
type Call = TSESTree.CallExpression | TSESTree.NewExpression;

export interface HandOffs {
  /** The nodes that can change the value, in no order. */
  readonly changes: ReadonlySet<TSESTree.Node>;
  /** For a parameter: where the value sits in what its function returns. */
  readonly returned: readonly KeyPath[];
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
function inList(path: KeyPath): KeyPath {
  return [null, ...path.slice(1)];
}

/** `path` below `key`, or null when the value is not there. The value itself (`[]`) has parts under every key. */
function pathUnder(path: KeyPath, key: string | null): KeyPath | null {
  if (path.length === 0) {
    return key === 'length' ? null : path;
  }
  return key === null || path[0] === null || path[0] === key ? path.slice(1) : null;
}

/** The names a pattern gives the value to, or null when it stores it anywhere else. */
function boundNames(
  target: TSESTree.Node,
  path: KeyPath,
): { readonly name: TSESTree.Identifier; readonly path: KeyPath }[] | null {
  switch (target.type) {
    case AST_NODE_TYPES.Identifier:
      return [{ name: target, path }];
    case AST_NODE_TYPES.AssignmentPattern:
      return boundNames(target.left, path);
    case AST_NODE_TYPES.ObjectPattern:
      return allNames(
        target.properties.map((property) => {
          if (property.type === AST_NODE_TYPES.RestElement) {
            return boundNames(property.argument, path.length === 0 ? [null] : path);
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
  /** References whose first or second key is not fixed, by the first key; `''` when that is not fixed either. */
  readonly open: ReadonlyMap<string, readonly Reference[]>;
  readonly byKeys: ReadonlyMap<string, readonly Reference[]>;
}

const REFERENCE_INDEX = new WeakMap<Variable, ReferenceIndex>();

function referenceIndex(variable: Variable): ReferenceIndex {
  const known = REFERENCE_INDEX.get(variable);
  if (known !== undefined) {
    return known;
  }
  const open = new Map<string, Reference[]>();
  const byKeys = new Map<string, Reference[]>();
  for (const reference of variable.references) {
    const first = reference.identifier.parent;
    const firstKey =
      first?.type === AST_NODE_TYPES.MemberExpression && first.object === reference.identifier ? memberKey(first) : null;
    const second = firstKey === null ? undefined : first?.parent;
    const secondKey =
      second?.type === AST_NODE_TYPES.MemberExpression && second.object === first ? memberKey(second) : null;
    const [group, key] =
      secondKey === null ? [open, firstKey ?? ''] : [byKeys, JSON.stringify([firstKey, secondKey])];
    const list = group.get(key);
    if (list === undefined) {
      group.set(key, [reference]);
    } else {
      list.push(reference);
    }
  }
  const index = { all: variable.references, open, byKeys };
  REFERENCE_INDEX.set(variable, index);
  return index;
}

/**
 * The references that can lead to the value at `path`. A handler that reads
 * many fields of one request (`req.query.a`, `req.query.b`, ...) asks once per
 * field, so the references that read another field are left out by key.
 */
function referencesTo(variable: Variable, path: KeyPath): readonly Reference[] {
  const [first, second] = path;
  const { all, open, byKeys } = referenceIndex(variable);
  if (first == null || second == null) {
    return all;
  }
  return [
    ...(open.get('') ?? []),
    ...(open.get(first) ?? []),
    ...(byKeys.get(JSON.stringify([first, second])) ?? []),
  ];
}

const HAND_OFFS = new WeakMap<Variable, Map<string, HandOffs | 'open'>>();

/**
 * Every place that can change the value `variable` holds at `path`. The answer
 * does not depend on where the value is used, so it is kept per binding and
 * path; a chain of helpers that each call the next twice stays linear.
 */
export function handOffs(
  variable: Variable,
  path: KeyPath,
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
  // A helper that reaches itself is not followed round: the inner call counts as a change.
  if (cached === 'open' || nesting > MAX_NESTING) {
    return { changes: new Set([variable.scope.block]), returned: [] };
  }
  known.set(key, 'open');
  const result = new HandOffWalk(variable, sourceCode, { exact, helper, nesting }).run(path);
  known.set(key, result);
  return result;
}

class HandOffWalk {
  private readonly returned: KeyPath[] = [];
  private readonly seen = new Map<Variable, Set<string>>();
  /** Takes over from an `exact` walk where it reaches the value: from there on every call counts. */
  private readonly valueWalk: HandOffWalk | null;

  constructor(
    private readonly start: Variable,
    private readonly sourceCode: SourceCode,
    private readonly options: WalkOptions,
    private readonly changes = new Set<TSESTree.Node>(),
    /** Callbacks run by the call they are passed to, with what to do with the value they return. */
    private readonly callbacks = new Map<TSESTree.Node, (path: KeyPath) => void>(),
  ) {
    this.valueWalk = options.exact
      ? new HandOffWalk(start, sourceCode, { ...options, exact: false }, changes, callbacks)
      : null;
  }

  run(path: KeyPath): HandOffs {
    this.followBinding(this.start, path, this.start.scope.block);
    return { changes: this.changes, returned: this.returned };
  }

  /** Follows every read of a binding that holds the value at `path`; `at` is where it was given it. */
  private followBinding(variable: Variable, path: KeyPath, at: TSESTree.Node): void {
    const key = JSON.stringify(path);
    const seen = this.seen.get(variable) ?? new Set<string>();
    if (seen.has(key)) {
      return;
    }
    if (path.length > MAX_FLOW_DEPTH) {
      this.changes.add(at);
      return;
    }
    this.seen.set(variable, seen.add(key));
    for (const reference of referencesTo(variable, path)) {
      if (reference.isRead()) {
        this.follow(reference.identifier, path);
      }
    }
  }

  /** Follows the value into the names a pattern or plain target declares or assigns. */
  private followTarget(target: TSESTree.Node, path: KeyPath, at: TSESTree.Node): void {
    const names = boundNames(target, path);
    if (names === null) {
      this.changes.add(at);
      return;
    }
    for (const { name, path: inner } of names) {
      const variable = variableOf(name, this.sourceCode);
      if (variable === null) {
        this.changes.add(at);
      } else {
        this.followBinding(variable, inner, at);
      }
    }
  }

  /** Follows the value from `node`, an expression that holds it at `path`, to what is done with it there. */
  private follow(node: TSESTree.Node, path: KeyPath): void {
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
        this.follow(parent, [shifted ? null : String(index), ...path]);
        return;
      }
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
          this.changes.add(parent.parent);
        }
        return;
      case AST_NODE_TYPES.WithStatement:
        // The body names the parts of the object without a reference to it.
        if (parent.object === node && !this.isAboveValue) {
          this.changes.add(parent);
        }
        return;
      case AST_NODE_TYPES.YieldExpression:
      case AST_NODE_TYPES.ThrowStatement:
      case AST_NODE_TYPES.AssignmentPattern:
      case AST_NODE_TYPES.PropertyDefinition:
        this.changes.add(parent);
        return;
      default:
        return;
    }
  }

  /** True while the walk is still on a request object, or a part of it above the value. */
  private get isAboveValue(): boolean {
    return this.valueWalk !== null;
  }

  private followMember(member: TSESTree.MemberExpression, path: KeyPath): void {
    let outer: TSESTree.Node = member;
    while (outer.parent !== undefined && peelChain(outer.parent) === member) {
      outer = outer.parent;
    }
    const use = outer.parent as TSESTree.Node;
    const key = memberKey(member);
    if (isWriteTarget(outer, use)) {
      // With keys left, the write gives the holder another value and leaves this one alone.
      if (path.length === 0) {
        this.changes.add(use);
      }
      return;
    }
    // Read in any way, not only called: `x.push.call(x, y)`, `const add = x.push`.
    if (path.length === 0 && key !== null && MUTATING_METHODS.has(key)) {
      this.changes.add(member);
      return;
    }
    if (use.type === AST_NODE_TYPES.CallExpression && use.callee === outer) {
      this.followMethod(use, key, path);
      return;
    }
    const inner = pathUnder(path, key);
    if (inner !== null) {
      this.follow(outer, inner);
    }
  }

  /** A method called on the value (`path` empty) or on an object that holds it. */
  private followMethod(call: TSESTree.CallExpression, method: string | null, path: KeyPath): void {
    if (method === null) {
      this.changes.add(call);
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
      this.followCallback(call, method === 'then' ? [path] : [], (returned) => this.follow(call, returned));
      if (method !== 'then') {
        this.follow(call, path);
      }
      return;
    }
    if (ELEMENT_CALLBACKS.has(method)) {
      const element = pathUnder(path, null) ?? path;
      this.followCallback(call, [element, null, path], (returned) => {
        if (method === 'map' || method === 'flatMap') {
          this.follow(call, [null, ...returned]);
        }
      });
    } else if (path.length === 0 && call.arguments.some((argument) => isFunctionNode(argument))) {
      // `reduce` and the like hand the elements to a callback in an order of their own.
      this.changes.add(call);
      return;
    }
    if (method === 'map' || method === 'flatMap') {
      return;
    }
    if (ELEMENT_METHODS.has(method)) {
      this.follow(call, path.slice(1));
    } else if (LIST_METHODS.has(method)) {
      this.follow(call, inList(path));
    } else if (path.length === 0) {
      if (!PLAIN_RESULT_METHODS.has(method)) {
        this.follow(call, path);
      }
    } else if (!PLAIN_RESULT_METHODS.has(method)) {
      // A method of the holder's own can reach the value through `this`.
      this.changes.add(call);
    }
  }

  /**
   * Follows the value into the parameters of a callback the call runs.
   * `received` is the path of the value in each argument the callback gets,
   * null for one that does not hold it.
   */
  private followCallback(
    call: TSESTree.CallExpression,
    received: readonly (KeyPath | null)[],
    onReturn: (path: KeyPath) => void,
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
        this.changes.add(call);
      }
      return;
    }
    if (
      (callback.type !== AST_NODE_TYPES.ArrowFunctionExpression && callback.type !== AST_NODE_TYPES.FunctionExpression) ||
      readsArguments(callback, this.sourceCode) ||
      callback.params.some((param) => param.type === AST_NODE_TYPES.RestElement)
    ) {
      this.changes.add(call);
      return;
    }
    this.callbacks.set(callback, onReturn);
    for (const [index, param] of callback.params.entries()) {
      const path = received[index];
      if (path != null) {
        this.followTarget(param, path, call);
      }
    }
  }

  private followArgument(argument: TSESTree.Node, call: Call, path: KeyPath): void {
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
        this.follow(call, path);
        return;
      }
      if ((method === 'push' || method === 'unshift') && this.storeInList(callee.object, call, path)) {
        return;
      }
      if (method === 'concat' && peelChain(callee.object).type === AST_NODE_TYPES.ArrayExpression) {
        // `[].concat(x)` copies the elements of a list and keeps anything else whole.
        this.follow(call, path.length === 0 ? [null] : path);
        this.follow(call, [null, ...path]);
        return;
      }
    }
    if (onlyReadsArguments(call, path.length === 0, this.sourceCode)) {
      return;
    }
    if (!this.followLocalCall(argument, call, path)) {
      this.changes.add(call);
    }
  }

  /** `list.push(x)` on a list this file declares: the list holds the value from there on. */
  private storeInList(receiver: TSESTree.Node, call: Call, path: KeyPath): boolean {
    const name = peelChain(receiver);
    const variable = name.type === AST_NODE_TYPES.Identifier ? variableOf(name, this.sourceCode) : null;
    const def = variable?.defs[0];
    if (
      variable === null ||
      !isConstBinding(variable) ||
      def?.type !== 'Variable' ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init?.type !== AST_NODE_TYPES.ArrayExpression
    ) {
      return false;
    }
    this.followBinding(variable, [null, ...path], call);
    return true;
  }

  /**
   * A call of a function of this file: a change when its parameter is changed
   * inside, else the value goes on from what the function returns. False when
   * the function cannot be followed.
   */
  private followLocalCall(argument: TSESTree.Node, call: Call, path: KeyPath): boolean {
    const fn = call.type === AST_NODE_TYPES.CallExpression ? localFunction(call.callee, this.sourceCode) : null;
    if (fn === null || this.mayBeReplaced(call.callee)) {
      return false;
    }
    const index = call.arguments.indexOf(argument as TSESTree.CallExpressionArgument);
    if (
      readsArguments(fn, this.sourceCode) ||
      fn.generator ||
      call.arguments.slice(0, index).some((before) => before.type === AST_NODE_TYPES.SpreadElement) ||
      fn.params.some((param) => param.type === AST_NODE_TYPES.RestElement)
    ) {
      return false;
    }
    const param = fn.params[index];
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
      if (inside.changes.size > 0) {
        return false;
      }
      for (const returned of inside.returned) {
        this.follow(call, returned);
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

  private followSpread(spread: TSESTree.SpreadElement, path: KeyPath): void {
    const target = spread.parent;
    if (target.type === AST_NODE_TYPES.ArrayExpression) {
      this.follow(target, inList(path));
    } else if (target.type === AST_NODE_TYPES.ObjectExpression) {
      this.follow(target, path.length === 0 ? [null] : path);
    } else if (
      (target.type === AST_NODE_TYPES.CallExpression || target.type === AST_NODE_TYPES.NewExpression) &&
      !this.isAboveValue &&
      !onlyReadsArguments(target, path.length <= 1, this.sourceCode)
    ) {
      this.changes.add(target);
    }
  }

  private followAssignment(assignment: TSESTree.AssignmentExpression, path: KeyPath): void {
    if (!['=', '||=', '??=', '&&='].includes(assignment.operator)) {
      return;
    }
    const target = peelChain(assignment.left);
    if (target.type === AST_NODE_TYPES.MemberExpression) {
      const keys: (string | null)[] = [];
      let root: TSESTree.Node = target;
      while (root.type === AST_NODE_TYPES.MemberExpression) {
        keys.unshift(memberKey(root));
        root = peelChain(root.object);
      }
      const variable = root.type === AST_NODE_TYPES.Identifier ? variableOf(root, this.sourceCode) : null;
      if (variable?.defs[0]?.type === 'Variable') {
        this.followBinding(variable, [...keys, ...path], assignment);
      }
    } else {
      this.followTarget(target, path, assignment);
    }
    if (assignment.parent.type !== AST_NODE_TYPES.ExpressionStatement) {
      this.follow(assignment, path);
    }
  }

  /**
   * The value is returned. From the function that owns the binding it is out of
   * reach by then; from a followed callback or helper it goes on in the call;
   * from any other nested function it goes to whoever calls that.
   */
  private leaveFunction(node: TSESTree.Node, path: KeyPath): void {
    const fn = enclosingFunction(node);
    const onReturn = fn === null ? undefined : this.callbacks.get(fn);
    if (onReturn !== undefined) {
      onReturn(path);
    } else if (fn !== null && fn === this.options.helper) {
      this.returned.push(path);
    } else if (fn !== this.start.scope.variableScope.block && !this.isAboveValue) {
      this.changes.add(node);
    }
  }
}
