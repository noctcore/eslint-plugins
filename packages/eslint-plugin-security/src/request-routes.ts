import { enclosingFunction, forEachDescendant, type FunctionNode, isFunctionNode, isSelfOrAncestor } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import {
  type Argument,
  argumentsOwner,
  cached,
  CountFacts,
  directCall,
  isAssigning,
  MERGE_FUNCTIONS,
  patternTop,
} from './count-facts';
import { calledName, fromList, insideElement, isOpen, type Key, memberKey, type Path, pastWrite, throughPattern } from './count-paths';
import { outermost, propertyKey, unwrap } from './expressions';
import {
  BODY_READER,
  COPY_FUNCTIONS,
  DATA_PARSER,
  DECODING_METHOD,
  ELEMENT_METHODS,
  isRequestDecorated,
  LIST_METHODS,
  NAMED_TEXT_READERS,
  NUMBER_METHODS,
  RAW_BODY_READER,
  readsInput,
  readsThroughHop,
  TEXT_FUNCTIONS,
} from './request-reads';
import { ARRAY_WRITERS, isRequestFieldParameter } from './request-taint';

/*
 * Whether the file shows any route from the request to a value, for
 * `const { length } = x`, which the HTML rule accepts without seeing that `x`
 * is a list.
 *
 * `./request-count` answers for one exact path and trusts what it cannot
 * resolve. That suits `x.length`, which is nearly always a number. This walk
 * errs the other way: a function the file calls in a way it cannot tie to one
 * definition may return any of its arguments, and a write into an object
 * counts through every name, literal, call and return the object passes. It
 * does not keep the calls of a function apart, nor the order of statements.
 *
 * Trusted are only what the design of the rule asks for: a call into another
 * module, whatever it is given (`await db.search(req.query.q)`), a new list or
 * a string read for its own length, and the request fields the server fills.
 */

type Variable = TSESLint.Scope.Variable;
type CallNode = TSESTree.CallExpression | TSESTree.NewExpression;
type ClassNode = TSESTree.ClassDeclaration | TSESTree.ClassExpression;

/** What to follow next: what a node gives, or what is written into an object where it stands. */
interface Step {
  readonly kind: 'value' | 'object';
  readonly node: TSESTree.Node;
  /** The keys still to be read, cut to the first few. */
  readonly keys: Path;
  /** For `object`: the part of the object followed that `node` holds. */
  readonly at: Path;
  /** Text counts too, not only an object the requester built. */
  readonly text: boolean;
}

/** Any part of a value. */
const ANYWHERE: Path = [null];
/** Keys a step keeps. What is cut off reads as "any part". */
const MAX_KEYS = 4;
/** Steps one question may take before it is refused. */
const MAX_STEPS = 6000;
/** Bindings looked through for the function behind a call before it is taken for one of the file. */
const MAX_LOOKED = 200;
/** Methods that put a value into the collection they are called on. */
const WRITING_METHODS: ReadonlySet<string> = new Set([...ARRAY_WRITERS, 'set', 'add', 'append', 'with', 'concat']);
/** Methods of a string that return a string, or a new list. */
const STRING_METHODS: ReadonlySet<string> = new Set([
  'trim',
  'trimStart',
  'trimEnd',
  'toString',
  'toLowerCase',
  'toUpperCase',
  'match',
  'replace',
  'replaceAll',
  'substring',
  'substr',
  'padStart',
  'padEnd',
  'normalize',
  'repeat',
  'join',
]);
/** Functions of the language that return a string or a list, each with a `length` of its own. */
const FRESH_RESULT =
  /^(?:String|String\.fromCharCode|JSON\.stringify|Object\.(?:keys|values|entries)|Array\.(?:from|of)|Array|Set|Map|(?:en|de)codeURI(?:Component)?|escape|unescape|atob|btoa)$/u;
/** Functions of the language and of libraries that hand their arguments on, beside those `./request-reads` names. */
const HANDS_ON =
  /^(?:Object\.\w+|Array(?:\.\w+)?|Set|Map|Promise(?:\.\w+)?|Reflect\.\w+|Response|Request|cookie\.parse|url\.parse|(?:events\.)?once|Function)$/u;
/** Functions of a library that call a callback with parts of their other arguments: `_.each(list, fn)`. */
const PASSES_ON = /^(?:each\w*|forEach\w*|map\w*|filter|reduce|tap|setTimeout|setImmediate|nextTick)$/u;
/** Functions of the language whose result has the parts of their argument. */
const SAME_SHAPE = /^(?:Object|Object\.create|Proxy|Promise\.(?:all|resolve))$/u;
/** Containers and copies that keep the object they are given. */
const KEEPS_OBJECT = /^(?:Object|Object\.create|Proxy|Set|Map|Array\.(?:from|of)|Promise\.\w+)$/u;
/** Clients whose result is the answer of another server, also under the name `req`. */
const HTTP_CLIENT = /^(?:fetch|got|axios|ky|superagent|undici)$/u;

/** A key, with `#name` for a private one. */
function keyOf(node: TSESTree.Node, computed: boolean): Key {
  if (node.type === AST_NODE_TYPES.PrivateIdentifier) {
    return `#${node.name}`;
  }
  if (node.type === AST_NODE_TYPES.Literal) {
    return String(node.value);
  }
  return !computed && node.type === AST_NODE_TYPES.Identifier ? node.name : null;
}

function memberName(node: TSESTree.MemberExpression): Key {
  return memberKey(node) ?? keyOf(node.property, node.computed);
}

function isClass(node: TSESTree.Node): node is ClassNode {
  return node.type === AST_NODE_TYPES.ClassDeclaration || node.type === AST_NODE_TYPES.ClassExpression;
}

function isCall(node: TSESTree.Node | undefined | null): node is CallNode {
  return node?.type === AST_NODE_TYPES.CallExpression || node?.type === AST_NODE_TYPES.NewExpression;
}

/** `JSON.parse`, `merge`. Only the method for a callee whose object has no name. */
function dottedName(callee: TSESTree.Node): string {
  const called = calledName(callee);
  return called === null ? '' : called.root === null || called.root === '' ? called.method : `${called.root}.${called.method}`;
}

/** True when only the value's own `length` is asked for. */
function isOwnLength({ keys, text }: Pick<Step, 'keys' | 'text'>): boolean {
  return !text && keys.length === 1 && keys[0] === 'length';
}

/** The name a function, or a call, goes by: its own, or the key it is kept or called under. */
function functionName(fn: FunctionNode): Key {
  const parent = fn.parent as TSESTree.Node | undefined;
  switch (parent?.type) {
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.id.type === AST_NODE_TYPES.Identifier ? parent.id.name : null;
    case AST_NODE_TYPES.Property:
    case AST_NODE_TYPES.MethodDefinition:
    case AST_NODE_TYPES.PropertyDefinition:
      return keyOf(parent.key, parent.computed);
    case AST_NODE_TYPES.AssignmentExpression: {
      const { left } = parent;
      return left.type === AST_NODE_TYPES.MemberExpression ? memberName(left) : keyOf(left, false);
    }
    default:
      return fn.type === AST_NODE_TYPES.ArrowFunctionExpression ? null : (fn.id?.name ?? null);
  }
}

/** Where a binding is used, by the key read from it there. Null for any other use, and for a key known only at run time. */
function usesByKey(variable: Variable): ReadonlyMap<Key, readonly TSESTree.Node[]> {
  const uses = new Map<Key, TSESTree.Node[]>();
  for (const reference of variable.references) {
    const { identifier } = reference;
    const user = identifier.parent;
    if (reference.isRead()) {
      const key = user?.type === AST_NODE_TYPES.MemberExpression && user.object === identifier ? memberName(user) : null;
      // `o.push(x)` and `o.forEach(...)` write under other keys.
      const isCalled = key !== null && isCall(user?.parent);
      cached(uses, isCalled ? null : key, () => []).push(identifier);
    } else if (user?.type === AST_NODE_TYPES.AssignmentExpression && user.left === identifier) {
      // `(o = {}).items = value`.
      cached(uses, null, () => []).push(user);
    }
  }
  return uses;
}

/** The keys to read from a holder that keeps the part `at` of an object under `under`. Null when that part is not read. */
function keysUnder(keys: Path, at: Path, under: Path): Path | null {
  const rest = pastWrite(keys, at);
  return rest === null ? null : [...under, ...(rest === 'short' || rest.length === 0 ? ANYWHERE : rest)];
}

/** Answers, for one file, whether request data may reach a value. */
export class RequestRoutes {
  /** The steps of every question answered with no: nothing they lead to is the request's. */
  private readonly clean = new Map<TSESTree.Node | Variable, Set<string>>();
  private readonly shown = new Map<TSESTree.Node | Variable, boolean>();
  private readonly uses = new Map<Variable, ReadonlyMap<Key, readonly TSESTree.Node[]>>();
  private seen = new Map<TSESTree.Node | Variable, Set<string>>();
  private pending: Step[] = [];
  private names: { readonly functions: Map<string, FunctionNode[]>; readonly calls: Map<string, CallNode[]> } | null = null;

  constructor(
    private readonly facts: CountFacts,
    /** True when a check shows the value to be a list or a string where it stands. */
    private readonly isProvenList: (node: TSESTree.Node) => boolean,
  ) {}

  /** True when request data may reach the value whose `length` is read, or the walk runs out of steps. */
  reach(object: TSESTree.Node): boolean {
    this.seen = new Map();
    this.pending = [];
    this.value(object, ['length'], false);
    let left = MAX_STEPS;
    for (let step = this.pending.pop(); step !== undefined; step = this.pending.pop()) {
      left -= 1;
      if (left === 0 || this.take(step)) {
        return true;
      }
    }
    for (const [node, states] of this.seen) {
      const known = cached(this.clean, node, () => new Set<string>());
      states.forEach((state) => known.add(state));
    }
    return false;
  }

  /* ---- steps ------------------------------------------------------------ */

  private value(node: TSESTree.Node | null | undefined, keys: Path | null, text: boolean): void {
    if (node != null && keys !== null) {
      this.pending.push({ kind: 'value', node: unwrap(node), keys: keys.length === 0 ? ANYWHERE : keys.slice(0, MAX_KEYS), at: [], text });
    }
  }

  /** Follows everything a value holds. */
  private all(node: TSESTree.Node | null | undefined): void {
    this.value(node, ANYWHERE, true);
  }

  private object(node: TSESTree.Node, at: Path, { keys, text }: Pick<Step, 'keys' | 'text'>): void {
    this.pending.push({ kind: 'object', node, keys: keys.slice(0, MAX_KEYS), at: at.slice(0, MAX_KEYS), text });
  }

  private take(step: Step): boolean {
    const { kind, node, keys, at, text } = step;
    if (this.visited(node, `${kind}${text ? 't' : 'c'}${JSON.stringify(keys)}${JSON.stringify(at)}`)) {
      return false;
    }
    if (kind === 'object') {
      this.climb(step);
      return false;
    }
    return this.read(step);
  }

  /** Records a state. One seen before, in this question or in one answered with no, adds nothing. */
  private visited(at: TSESTree.Node | Variable, state: string): boolean {
    const states = cached(this.seen, at, () => new Set<string>());
    if (states.has(state) || this.clean.get(at)?.has(state) === true) {
      return true;
    }
    states.add(state);
    return false;
  }

  /** Follows one value a step on. True when it is the request's. */
  private read(step: Step): boolean {
    const { node, keys, text } = step;
    const own = isOwnLength(step);
    if (isFunctionNode(node)) {
      this.facts.returnsOf(node).forEach((value) => this.value(value, keys, text));
      this.facts.yieldsOf(node).forEach(({ argument }) => this.all(argument));
      return false;
    }
    if (isClass(node)) {
      this.classMembers(node, step);
      return false;
    }
    switch (node.type) {
      case AST_NODE_TYPES.Identifier:
        return (own && this.isProvenList(node)) ? false : this.identifier(step, node);
      case AST_NODE_TYPES.ThisExpression:
        this.named(keys[0] ?? null).forEach((fn) => this.value(fn, keys.slice(1), text));
        return readsThroughHop(keys, true);
      case AST_NODE_TYPES.MemberExpression: {
        const key = memberName(node);
        if (key !== 'length' && !(own && this.isProvenList(node))) {
          this.value(node.object, [key, ...keys], text);
        }
        return false;
      }
      case AST_NODE_TYPES.LogicalExpression:
        if (node.operator !== '&&') {
          this.value(node.left, keys, text);
        }
        this.value(node.right, keys, text);
        return false;
      case AST_NODE_TYPES.ConditionalExpression:
        this.value(node.consequent, keys, text);
        this.value(node.alternate, keys, text);
        return false;
      case AST_NODE_TYPES.SequenceExpression:
        this.value(node.expressions.at(-1), keys, text);
        return false;
      case AST_NODE_TYPES.YieldExpression:
        this.value(node.argument, keys, text);
        return false;
      case AST_NODE_TYPES.AssignmentExpression:
        this.value(node.right, keys, text);
        if (node.operator !== '=') {
          this.value(node.left, keys, text);
        }
        return false;
      case AST_NODE_TYPES.TemplateLiteral:
        if (!own) {
          node.expressions.forEach((expression) => this.all(expression));
        }
        return false;
      case AST_NODE_TYPES.TaggedTemplateExpression:
        if (this.isShown(node.tag, true)) {
          this.value(node.tag, keys, text);
          this.all(node.quasi);
        } else if (!own && calledName(unwrap(node.tag))?.root === 'String') {
          this.all(node.quasi);
        }
        return false;
      case AST_NODE_TYPES.BinaryExpression:
        if (!own && node.operator === '+') {
          this.all(node.left);
          this.all(node.right);
        }
        return false;
      case AST_NODE_TYPES.ArrayExpression:
        this.arrayLiteral(step, node);
        return false;
      case AST_NODE_TYPES.ObjectExpression:
        this.objectLiteral(step, node);
        return false;
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        return this.call(step, node);
      default:
        return false;
    }
  }

  private arrayLiteral({ keys, text }: Step, node: TSESTree.ArrayExpression): void {
    const inside = insideElement(keys);
    if (inside === null) {
      return;
    }
    const head = keys[0] ?? null;
    // Only a list that is taken apart on the spot still has its elements where they are written.
    const place = outermost(node).parent;
    const isFixed =
      (place?.type === AST_NODE_TYPES.VariableDeclarator && place.id.type === AST_NODE_TYPES.ArrayPattern) ||
      (isCall(place) && calledName(unwrap(place.callee))?.root === 'Promise');
    const hasSpread = node.elements.some((element) => element?.type === AST_NODE_TYPES.SpreadElement);
    const elements = isFixed && !hasSpread && !isOpen(head) ? [node.elements[Number(head)]] : node.elements;
    for (const element of elements) {
      if (element?.type === AST_NODE_TYPES.SpreadElement) {
        this.value(element.argument, fromList(inside), text);
      } else {
        this.value(element, inside, text);
      }
    }
  }

  private objectLiteral({ keys, text }: Step, node: TSESTree.ObjectExpression): void {
    const head = keys[0] ?? null;
    const rest = keys.slice(1);
    let last = 0;
    node.properties.forEach((property, index) => {
      if (!isOpen(head) && property.type === AST_NODE_TYPES.Property && property.kind === 'init' && propertyKey(property) === head) {
        last = index;
      }
    });
    for (const property of node.properties.slice(last)) {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        this.value(property.argument, keys, text);
      } else {
        const key = propertyKey(property);
        if (isOpen(head) || key === null || key === head || key === '__proto__') {
          this.value(property.value, rest, text || rest.length === 0);
        }
      }
    }
  }

  /** Follows what a class keeps under a key, its own or inherited. */
  private classMembers(node: ClassNode, { keys, text }: Step): void {
    const head = keys[0] ?? null;
    for (const member of node.body.body) {
      if (member.type === AST_NODE_TYPES.MethodDefinition || member.type === AST_NODE_TYPES.PropertyDefinition) {
        const key = keyOf(member.key, member.computed);
        if (isOpen(head) || key === null || key === head) {
          this.value(member.value, keys.slice(1), text);
        }
      }
    }
    this.value(node.superClass, keys, text);
  }

  /* ---- bindings --------------------------------------------------------- */

  private identifier(step: Step, node: TSESTree.Identifier): boolean {
    const { keys, text } = step;
    if (this.isRequest(node)) {
      return readsInput(isOwnLength(step) ? ANYWHERE : keys, text);
    }
    if (readsThroughHop(keys, text)) {
      return true;
    }
    const variable = this.facts.variable(node);
    if (variable === null || variable.defs.length === 0) {
      if (node.name === 'arguments') {
        this.argumentsOf(node);
      } else if (node.name === 'exports' || node.name === 'module') {
        const name = node.name === 'module' ? keys[1] : keys[0];
        this.named(name ?? null).forEach((fn) => this.all(fn));
      }
      return false;
    }
    if (this.visited(variable, `value${text ? 't' : 'c'}${JSON.stringify(keys)}`)) {
      return false;
    }
    for (const def of variable.defs) {
      if (def.type === 'FunctionName' || def.type === 'ClassName') {
        this.value(def.node, keys, text);
      } else if (def.type === 'Parameter' && isFunctionNode(def.node) && this.parameter(step, variable, def.name, def.node)) {
        return true;
      } else if (def.type === 'CatchClause' && def.node.parent.type === AST_NODE_TYPES.TryStatement) {
        forEachDescendant(def.node.parent.block, this.facts.sourceCode.visitorKeys, (inner) => {
          if (inner.type === AST_NODE_TYPES.ThrowStatement) {
            this.all(inner.argument);
          }
        });
      }
    }
    for (const store of this.facts.wholeStores(variable)) {
      if (store.textOnly === true) {
        if (!isOwnLength(step)) {
          this.all(store.value);
        }
        continue;
      }
      const path = store.pattern === undefined ? keys : throughPattern(store.pattern.name, store.pattern.top, keys);
      this.value(store.value, path !== null && store.each === true ? fromList(path) : path, text);
    }
    this.objectOf(variable, [], step);
    return false;
  }

  /** True for the request object by name, also one the file waits for, unless it is the answer of an HTTP client. */
  private isRequest(node: TSESTree.Identifier): boolean {
    if (this.facts.isRequest(node)) {
      return true;
    }
    const source = this.facts.awaitedRequest(node);
    if (source === null) {
      return false;
    }
    let root = unwrap(source);
    while (isCall(root) || root.type === AST_NODE_TYPES.MemberExpression) {
      root = unwrap(isCall(root) ? root.callee : root.object);
    }
    return root.type !== AST_NODE_TYPES.Identifier || !HTTP_CLIENT.test(root.name);
  }

  /** Follows what the calls of a function give a parameter. True when it is request input by itself. */
  private parameter(step: Step, variable: Variable, name: TSESTree.Node, fn: FunctionNode): boolean {
    const { keys, text } = step;
    const index = fn.params.findIndex((candidate) => isSelfOrAncestor(candidate, name));
    const param = fn.params[index];
    const inner = param === undefined ? null : throughPattern(name, param, keys);
    if (param === undefined || inner === null) {
      return false;
    }
    if (isRequestDecorated(name, this.facts.sourceCode)) {
      return true;
    }
    const sites = this.facts.callSites(fn);
    if (!sites.some(({ kind }) => kind === 'call' || kind === 'callback') && isRequestFieldParameter(variable) && readsInput(inner, text)) {
      return true;
    }
    const isRest = param.type === AST_NODE_TYPES.RestElement;
    const path = isRest ? insideElement(inner) : inner;
    if (path === null) {
      return false;
    }
    for (const site of sites) {
      switch (site.kind) {
        case 'call':
          this.argument(site.args, index, isRest, path, text);
          break;
        case 'listener':
          this.value(site.receiver, ANYWHERE, text);
          break;
        case 'given':
          if (BODY_READER.test(site.method) || RAW_BODY_READER.test(site.method) || PASSES_ON.test(site.method)) {
            site.args.forEach((argument) => this.all(argument));
          }
          break;
        case 'callback':
          if (site.method === 'then') {
            this.value(site.receiver, path, text);
          } else if (site.method.startsWith('reduce') && index === 0) {
            this.value(site.call.arguments[1] ?? site.receiver, site.call.arguments[1] === undefined ? fromList(path) : path, text);
            this.value(fn, path, text);
          } else if (index === 0 || !isOwnLength(step)) {
            this.value(site.receiver, fromList(path), text);
          }
          break;
      }
    }
    // Calls of the same name on an object the file does not tie to the function.
    this.callsOf(fn).forEach((call) => this.argument(directCall(call).args, index, isRest, path, text));
    const call = outermost(fn).parent;
    if (isCall(call) && call.callee !== outermost(fn) && this.isShown(call.callee, true)) {
      call.arguments.forEach((argument) => {
        if (argument !== outermost(fn)) {
          this.all(argument);
        }
      });
    }
    return false;
  }

  private argument(args: readonly Argument[], index: number, isRest: boolean, path: Path, text: boolean): void {
    const spread = args.findIndex((argument) => argument.spread);
    if (!isRest && (spread === -1 || index < spread)) {
      this.value(args[index]?.value, path, text);
      return;
    }
    args
      .slice(spread === -1 ? index : Math.min(index, spread))
      .forEach((argument) => this.value(argument.value, argument.spread ? fromList(path) : path, text));
  }

  private argumentsOf(node: TSESTree.Node): void {
    const fn = argumentsOwner(node);
    if (fn !== null) {
      const sites = this.facts.callSites(fn).flatMap((site) => (site.kind === 'call' ? site.args : []));
      const calls = this.callsOf(fn).flatMap((call) => directCall(call).args);
      [...sites, ...calls].forEach((argument) => this.all(argument.value));
    }
  }

  /* ---- calls ------------------------------------------------------------ */

  private call(step: Step, node: CallNode): boolean {
    const { keys, text } = step;
    const { callee, args, self } = directCall(node);
    const own = isOwnLength(step);
    const target = this.onlyFunction(callee);
    if (target !== null) {
      // Its parameters lead back to the arguments of its calls.
      this.value(target, keys, text);
      if (node.type === AST_NODE_TYPES.NewExpression) {
        // A constructor keeps them on `this`.
        args.forEach((argument) => this.all(argument.value));
      }
      return false;
    }
    if (callee.type === AST_NODE_TYPES.MemberExpression && memberName(callee) === 'bind') {
      this.value(callee.object, keys, text);
      args.forEach((argument) => this.all(argument.value));
      return false;
    }
    if (this.isShown(callee, true)) {
      // A function of this file, but not which one: what it returns may be any of its arguments.
      this.value(callee, keys, text);
      args.forEach((argument) => this.all(argument.value));
      return false;
    }
    const called = calledName(callee);
    const method = called?.method ?? '';
    const name = dottedName(callee);
    const inner = args.flatMap(({ value }) => this.facts.functionsOf(value).found.map(({ fn }) => fn));
    if (own && FRESH_RESULT.test(name)) {
      return false;
    }
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const holder = unwrap(callee.object);
      const isBorrowed =
        holder.type === AST_NODE_TYPES.ArrayExpression || (holder.type === AST_NODE_TYPES.MemberExpression && memberName(holder) === 'prototype');
      const object = self !== null && isBorrowed ? self : holder;
      if (this.facts.isRequestValue(object)) {
        // `req.get('x')` and `c.req.query('q')` return a string, `request.query(sql)` the rows of a database.
        const isNamed = args.length > 0 && (NAMED_TEXT_READERS.has(method) || (method === 'param' && object.type === AST_NODE_TYPES.MemberExpression));
        return !isNamed || (text && method !== 'query') || (text && object.type === AST_NODE_TYPES.MemberExpression);
      }
      if (own && (LIST_METHODS.has(method) || STRING_METHODS.has(method))) {
        return false;
      }
      // The parameters of a callback in this file lead back to the list or the promise it runs on.
      const isMapped = object !== self && inner.length > 0 && (method === 'map' || method === 'flatMap' || method === 'then' || (method === 'reduce' && args.length > 1));
      if (method === 'reduce') {
        this.value(args[1]?.value, keys, text);
      }
      // `headers.get('accept')`, `form.get('q')`: a string or a file.
      const isNamedText = own && method === 'get' && args.length === 1;
      if (!isMapped && !isNamedText && !NUMBER_METHODS.has(method)) {
        this.value(object, ANYWHERE, text);
      }
    } else if (callee.type === AST_NODE_TYPES.Identifier) {
      // `const { json } = req; json()`. A client may be called `request`.
      if (!this.isRequest(callee)) {
        this.value(callee, keys, text);
      }
    } else {
      this.value(callee, ANYWHERE, text);
    }
    this.handedOn(step, node, name, method, args);
    const isList = LIST_METHODS.has(method);
    inner.forEach((fn) => this.value(fn, isList ? insideElement(keys) : keys, text));
    return (BODY_READER.test(method) || (!own && RAW_BODY_READER.test(method))) && args.some(({ value }) => this.isEvent(unwrap(value)));
  }

  /** Follows the arguments a function of the language, a merge, a copy, a decoder or a parser hands on. */
  private handedOn({ keys, text }: Step, node: CallNode, name: string, method: string, args: readonly Argument[]): void {
    if (name === 'Promise' && node.type === AST_NODE_TYPES.NewExpression && args[0] !== undefined) {
      for (const { fn } of this.facts.functionsOf(args[0].value).found) {
        for (const site of this.facts.callsOfParameter(fn, 0)) {
          if (site.kind === 'call') {
            this.argument(site.args, 0, false, keys, text);
          } else if (site.kind === 'callback') {
            this.value(site.receiver, ANYWHERE, text);
          } else {
            (site.kind === 'given' ? site.args : [site.receiver]).forEach((value) => this.all(value));
          }
        }
      }
      return;
    }
    if (MERGE_FUNCTIONS.has(method) || COPY_FUNCTIONS.has(method) || SAME_SHAPE.test(name)) {
      args.forEach((argument) => this.value(argument.value, argument.spread ? fromList(keys) : keys, text));
      return;
    }
    const isHandedOn =
      HANDS_ON.test(name) ||
      TEXT_FUNCTIONS.has(name) ||
      DATA_PARSER.test(name) ||
      (text && DECODING_METHOD.test(method));
    if (isHandedOn || method === 'exec' || name === '_.get') {
      args.forEach((argument) => this.all(argument.value));
    }
  }

  private isEvent(node: TSESTree.Node): boolean {
    return this.facts.isRequestValue(node) || (node.type === AST_NODE_TYPES.Identifier && node.name === 'event');
  }

  /** The function a plain name is bound to for good, or one called where it is written. */
  private onlyFunction(callee: TSESTree.Node): FunctionNode | null {
    if (isFunctionNode(callee)) {
      return callee;
    }
    const variable = callee.type === AST_NODE_TYPES.Identifier ? this.facts.variable(callee) : null;
    const def = variable?.defs[0];
    if (variable === null || def === undefined || variable.defs.length !== 1) {
      return null;
    }
    const isWritten = variable.references.some((reference) => reference.isWrite() && reference.init !== true);
    if (isWritten) {
      return null;
    }
    if (def.type === 'FunctionName') {
      return isFunctionNode(def.node) ? def.node : null;
    }
    const init = def.type === 'Variable' && def.node.id === def.name && def.node.init !== null ? unwrap(def.node.init) : null;
    return init !== null && isFunctionNode(init) ? init : null;
  }

  /**
   * True when the function behind a callee may be one of this file: a name, a
   * parameter given one, a key of an object or class that holds functions, or
   * what such a function returns.
   */
  private isShown(callee: TSESTree.Node, isCalled: boolean): boolean {
    const node = unwrap(callee);
    return cached(this.shown, node, () => this.holdsFunction(node, isCalled, new Set()));
  }

  private holdsFunction(value: TSESTree.Node | null, isCalled: boolean, seen: Set<TSESTree.Node | Variable>): boolean {
    if (value === null) {
      return false;
    }
    const node = unwrap(value);
    if (seen.has(node)) {
      return false;
    }
    if (seen.size > MAX_LOOKED) {
      return true;
    }
    seen.add(node);
    const any = (nodes: readonly (TSESTree.Node | null)[], called = isCalled): boolean =>
      nodes.some((inner) => this.holdsFunction(inner, called, seen));
    if (isFunctionNode(node) || isClass(node)) {
      return true;
    }
    switch (node.type) {
      case AST_NODE_TYPES.Identifier:
        return this.nameHoldsFunction(node, any, seen);
      case AST_NODE_TYPES.MemberExpression: {
        const object = unwrap(node.object);
        const key = memberName(node);
        const isOwner =
          object.type === AST_NODE_TYPES.ThisExpression ||
          object.type === AST_NODE_TYPES.Super ||
          (object.type === AST_NODE_TYPES.Identifier && object.name === 'exports') ||
          (object.type === AST_NODE_TYPES.MemberExpression && calledName(object)?.root === 'module');
        return isOwner ? this.named(key).length > 0 : any([object], false);
      }
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression: {
        const made = unwrap(node.callee);
        const method = calledName(made)?.method ?? '';
        const target = this.onlyFunction(made);
        if (target !== null) {
          // What a constructor function builds has the methods of its prototype.
          return node.type === AST_NODE_TYPES.NewExpression || any(this.facts.returnsOf(target));
        }
        if (method === 'bind' && made.type === AST_NODE_TYPES.MemberExpression) {
          return any([made.object]);
        }
        // `memoize(fn)(x)` runs `fn`. `createClient({ onError() {} }).find(x)` does not.
        const isHolder = isCalled || MERGE_FUNCTIONS.has(method) || COPY_FUNCTIONS.has(method) || KEEPS_OBJECT.test(dottedName(made));
        return any([made], true) || (isHolder && any(node.arguments));
      }
      case AST_NODE_TYPES.SpreadElement:
        return any([node.argument]);
      case AST_NODE_TYPES.ObjectExpression:
        return any(node.properties.map((property) => (property.type === AST_NODE_TYPES.SpreadElement ? property.argument : property.value)));
      case AST_NODE_TYPES.ArrayExpression:
        return any(node.elements);
      case AST_NODE_TYPES.LogicalExpression:
        return any([node.left, node.right]);
      case AST_NODE_TYPES.ConditionalExpression:
        return any([node.consequent, node.alternate]);
      case AST_NODE_TYPES.SequenceExpression:
        return any(node.expressions.slice(-1));
      case AST_NODE_TYPES.AssignmentExpression:
        return any([node.right]);
      default:
        return false;
    }
  }

  private nameHoldsFunction(
    node: TSESTree.Identifier,
    any: (nodes: readonly (TSESTree.Node | null)[]) => boolean,
    seen: Set<TSESTree.Node | Variable>,
  ): boolean {
    const variable = this.facts.variable(node);
    if (variable === null || seen.has(variable)) {
      return false;
    }
    seen.add(variable);
    const written = [...this.facts.wholeStores(variable), ...this.facts.partStores(variable)].map((store) => store.value);
    const given = variable.defs.flatMap((def) => {
      if (def.type === 'FunctionName' || def.type === 'ClassName') {
        return [def.node as TSESTree.Node];
      }
      if (def.type === 'TSModuleName') {
        return this.functionsIn(def.node);
      }
      if (def.type !== 'Parameter' || !isFunctionNode(def.node)) {
        return [];
      }
      const fn = def.node;
      const index = fn.params.findIndex((param) => isSelfOrAncestor(param, def.name));
      const sites = this.facts.callSites(fn).flatMap((site) =>
        site.kind === 'call'
          ? site.args.filter((argument, position) => position === index || argument.spread).map((argument) => argument.value)
          : site.kind === 'callback'
            ? [site.receiver]
            : [],
      );
      return [...sites, ...this.callsOf(fn).flatMap((call) => call.arguments[index] ?? [])];
    });
    return any([...given, ...written]);
  }

  private functionsIn(node: TSESTree.Node): FunctionNode[] {
    const found: FunctionNode[] = [];
    forEachDescendant(node, this.facts.sourceCode.visitorKeys, (inner) => {
      if (isFunctionNode(inner)) {
        found.push(inner);
      }
    });
    return found;
  }

  /* ---- writes into an object -------------------------------------------- */

  private objectOf(variable: Variable, at: Path, step: Pick<Step, 'keys' | 'text'>): void {
    if (this.visited(variable, `object${step.text ? 't' : 'c'}${JSON.stringify(step.keys)}${JSON.stringify(at)}`)) {
      return;
    }
    const uses = cached(this.uses, variable, () => usesByKey(variable));
    const head = at.length === 0 ? (step.keys[0] ?? null) : null;
    const nodes = isOpen(head) ? [...uses.values()].flat() : [...(uses.get(head) ?? []), ...(uses.get(null) ?? [])];
    nodes.forEach((node) => this.object(node, at, step));
  }

  /** Follows what the names of a pattern or a declaration have written into them. */
  private objectsIn(declaration: TSESTree.Node, at: Path, step: Pick<Step, 'keys' | 'text'>, top?: TSESTree.Node): void {
    for (const variable of this.facts.sourceCode.getDeclaredVariables(declaration)) {
      const name = variable.defs[0]?.name;
      if (name !== undefined && (top === undefined || isSelfOrAncestor(top, name))) {
        const pattern = top ?? (declaration.type === AST_NODE_TYPES.VariableDeclarator ? declaration.id : null);
        const inside = pattern === null ? ANYWHERE : (throughPattern(name, pattern, []) ?? ANYWHERE);
        this.objectOf(variable, pattern === null ? ANYWHERE : [...at, ...inside], step);
      }
    }
  }

  /** Follows a value written at `to` in the object, when that is a part the question reads. */
  private wrote(step: Step, value: TSESTree.Node | null | undefined, to: Path, isListItem = false): void {
    if (to.length === 0) {
      return;
    }
    const rest = pastWrite(step.keys, to, isListItem);
    // A count kept under an open key (`o[i] = x`) is judged where the exact path is known.
    if (rest === null || (isOwnLength(step) && to.at(-1) === null)) {
      return;
    }
    if (rest === 'short' || rest.length === 0) {
      this.all(value);
    } else {
      this.value(value, rest, step.text);
    }
  }

  /** Climbs from where an object stands to everything that writes into it, or passes it on under another name. */
  private climb(step: Step): void {
    let place = outermost(step.node);
    let to = step.at;
    let from: Step = step;
    /** Goes on with the literal the object is written in. False when it takes no part the question reads. */
    const moveUp = (under: Path): boolean => {
      const keys = keysUnder(from.keys, to, under);
      from = { ...from, keys: keys ?? from.keys };
      to = [];
      return keys !== null;
    };
    for (let user = place.parent; user != null; user = place.parent) {
      switch (user.type) {
        case AST_NODE_TYPES.MemberExpression:
          if (user.object !== place) {
            return;
          }
          to = [...to, memberName(user)];
          break;
        case AST_NODE_TYPES.LogicalExpression:
          break;
        case AST_NODE_TYPES.ConditionalExpression:
          if (user.test === place) {
            return;
          }
          break;
        case AST_NODE_TYPES.SequenceExpression:
          if (user.expressions.at(-1) !== place) {
            return;
          }
          break;
        case AST_NODE_TYPES.AssignmentExpression:
          if (user.left === place) {
            this.wrote(from, user.right, to);
          } else if (isAssigning(user.operator)) {
            this.assigned(from, user.left, to);
          }
          break;
        case AST_NODE_TYPES.VariableDeclarator:
          this.objectsIn(user, to, from);
          return;
        case AST_NODE_TYPES.ForOfStatement:
        case AST_NODE_TYPES.ForInStatement:
          if (user.left === place) {
            this.wrote(from, user.right, to);
          } else if (user.right === place && user.left.type === AST_NODE_TYPES.VariableDeclaration) {
            this.objectsIn(user.left.declarations[0] as TSESTree.Node, [...to, null], from);
          }
          return;
        case AST_NODE_TYPES.Property:
          if (user.value !== place) {
            return;
          }
          if (user.parent.type === AST_NODE_TYPES.ObjectPattern) {
            this.patternTarget(from, place, to);
            return;
          }
          if (!moveUp([propertyKey(user)])) {
            return;
          }
          user = user.parent;
          break;
        case AST_NODE_TYPES.ArrayPattern:
        case AST_NODE_TYPES.RestElement:
        case AST_NODE_TYPES.AssignmentPattern:
          this.patternTarget(from, place, to);
          return;
        case AST_NODE_TYPES.ArrayExpression:
          if (!moveUp(ANYWHERE)) {
            return;
          }
          break;
        case AST_NODE_TYPES.SpreadElement:
          // A copy: only what is written into the parts it shares is a write to the object.
          if (isOwnLength(from) || user.parent.type !== AST_NODE_TYPES.ObjectExpression) {
            return;
          }
          this.spreadCopy(from, user.parent, to);
          return;
        case AST_NODE_TYPES.ReturnStatement:
        case AST_NODE_TYPES.ArrowFunctionExpression: {
          const fn = enclosingFunction(place);
          if (fn !== null && (user.type === AST_NODE_TYPES.ReturnStatement || user.body === place)) {
            for (const call of this.callsOf(fn)) {
              this.object(call, to, from);
            }
          }
          return;
        }
        case AST_NODE_TYPES.CallExpression:
        case AST_NODE_TYPES.NewExpression:
          if (!this.climbCall(from, user, place, to)) {
            return;
          }
          if (user.callee === place) {
            to = ANYWHERE;
          }
          break;
        default:
          return;
      }
      place = outermost(user);
    }
  }

  /** `({ a: o.items } = value)`, `for ([o.items] of list)`. */
  private patternTarget(step: Step, place: TSESTree.Node, to: Path): void {
    if (place.parent?.type === AST_NODE_TYPES.AssignmentPattern) {
      this.wrote(step, place.parent.right, to);
    }
    const user = patternTop(place).parent;
    if (user?.type === AST_NODE_TYPES.AssignmentExpression || user?.type === AST_NODE_TYPES.ForOfStatement) {
      if (to.length > 0 && pastWrite(step.keys, to) !== null) {
        this.all(user.right);
      }
    }
  }

  /** The object is assigned: the target is another name of it, or holds it. */
  private assigned(step: Step, left: TSESTree.Node, to: Path): void {
    if (left.type === AST_NODE_TYPES.ObjectPattern || left.type === AST_NODE_TYPES.ArrayPattern) {
      forEachDescendant(left, this.facts.sourceCode.visitorKeys, (node) => {
        const variable = node.type === AST_NODE_TYPES.Identifier ? this.facts.variable(node) : null;
        if (variable !== null) {
          this.objectOf(variable, [...to, ...(throughPattern(node, left, []) ?? ANYWHERE)], step);
        }
      });
      return;
    }
    const under: Key[] = [];
    let root: TSESTree.Node = left;
    while (root.type === AST_NODE_TYPES.MemberExpression) {
      under.unshift(memberName(root));
      root = unwrap(root.object);
    }
    const variable = root.type === AST_NODE_TYPES.Identifier ? this.facts.variable(root) : null;
    const keys = under.length === 0 ? step.keys : keysUnder(step.keys, to, under);
    if (variable !== null && keys !== null) {
      this.objectOf(variable, under.length === 0 ? to : [], { ...step, keys });
    }
  }

  /** Follows writes into the parts a spread copy shares with the object: `p.a.b = x` after `const p = { ...o }`. */
  private spreadCopy(step: Step, copy: TSESTree.ObjectExpression, to: Path): void {
    const place = outermost(copy);
    const user = place.parent;
    if (user?.type !== AST_NODE_TYPES.VariableDeclarator || user.id.type !== AST_NODE_TYPES.Identifier) {
      return;
    }
    const variable = this.facts.variable(user.id);
    for (const reference of variable?.references ?? []) {
      const member = outermost(reference.identifier).parent;
      const isPart = member?.type === AST_NODE_TYPES.MemberExpression && outermost(member).parent?.type === AST_NODE_TYPES.MemberExpression;
      if (reference.isRead() && isPart) {
        this.object(member, [...to, memberName(member)], step);
      }
    }
  }

  /** Follows what a call the object takes part in writes into it. True when the call may return the object, or a part of it. */
  private climbCall(step: Step, call: CallNode, place: TSESTree.Node, to: Path): boolean {
    const { callee, args, self } = directCall(call);
    const method = calledName(callee)?.method ?? '';
    const functions = args.flatMap(({ value }) => this.facts.functionsOf(value).found.map(({ fn }) => fn));
    const isReceiver = call.callee === place || (self !== null && outermost(self) === place);
    if (isReceiver) {
      if (WRITING_METHODS.has(method)) {
        const holder = call.callee === place ? to.slice(0, self === null ? -1 : -2) : to;
        args.forEach((argument) => this.wrote(step, argument.value, [...holder, null], true));
      }
      // `list.forEach((item) => { item.x = ...; })`.
      functions.forEach((fn) => this.objectsIn(fn, ANYWHERE, step));
      // `list.at(0).x = value`. What `db.create(...)` returns is not a part of `db`.
      return !isOwnLength(step) && (ELEMENT_METHODS.has(method) || LIST_METHODS.has(method) || method === 'values');
    }
    const others = args.filter(({ value }) => value !== place);
    if (MERGE_FUNCTIONS.has(method)) {
      const target = args.find(({ value }) => value.type !== AST_NODE_TYPES.Literal);
      if (target?.value !== place) {
        return !isOwnLength(step);
      }
      for (const { value, spread } of others) {
        const rest = to.length === 0 ? step.keys : pastWrite(step.keys, to);
        this.value(value, rest === null || rest === 'short' ? rest && ANYWHERE : spread ? fromList(rest) : rest, step.text);
      }
      return true;
    }
    if (COPY_FUNCTIONS.has(method) || KEEPS_OBJECT.test(dottedName(callee))) {
      return true;
    }
    const target = this.onlyFunction(callee);
    if (target !== null) {
      const index = args.findIndex(({ value }) => value === place);
      const param = target.params[index];
      const isPlain = param !== undefined && param.type !== AST_NODE_TYPES.RestElement && !args.some((argument) => argument.spread);
      this.objectsIn(target, isPlain ? to : ANYWHERE, step, isPlain ? param : undefined);
      return true;
    }
    if (this.isShown(callee, true)) {
      others.forEach((argument) => this.all(argument.value));
      return true;
    }
    functions.forEach((fn) => this.objectsIn(fn, ANYWHERE, step));
    return false;
  }

  /* ---- names ------------------------------------------------------------ */

  /** The functions the file keeps under a name or a key. */
  private named(key: Key): readonly FunctionNode[] {
    return key === null ? [] : (this.index().functions.get(key) ?? []);
  }

  /** The calls of a name or a key the function goes by. */
  private callsOf(fn: FunctionNode): readonly CallNode[] {
    const name = functionName(fn);
    return name === null ? [] : (this.index().calls.get(name) ?? []);
  }

  private index(): NonNullable<typeof this.names> {
    if (this.names === null) {
      const names = { functions: new Map<string, FunctionNode[]>(), calls: new Map<string, CallNode[]>() };
      const { ast, visitorKeys } = this.facts.sourceCode;
      forEachDescendant(ast, visitorKeys, (node) => {
        if (isFunctionNode(node)) {
          const name = functionName(node);
          if (name !== null) {
            cached(names.functions, name, () => []).push(node);
          }
        } else if (isCall(node)) {
          const { callee } = directCall(node);
          const name = callee.type === AST_NODE_TYPES.MemberExpression ? memberName(callee) : keyOf(callee, false);
          if (name !== null) {
            cached(names.calls, name, () => []).push(node);
          }
        }
      });
      this.names = names;
    }
    return this.names;
  }
}
