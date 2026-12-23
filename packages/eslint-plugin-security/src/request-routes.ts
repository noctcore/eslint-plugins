import { forEachDescendant, type FunctionNode, isFunctionNode, isSelfOrAncestor } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { type Argument, argumentsOwner, cached, CountFacts, directCall, MERGE_FUNCTIONS, ownerOfThis, parametersOf } from './count-facts';
import { calledName, dottedName, ENTRY_NAME, fromList, insideElement, isListIndex, isOpen, type Key, type Path, throughPattern } from './count-paths';
import { outermost, propertyKey, unwrap } from './expressions';
import { type Cell, keyOf, nameOf, ObjectCells, type ObjectWrite, plainKey } from './object-cells';
import {
  BODY_READER,
  COPY_FUNCTIONS,
  DATA_PARSER,
  DECODING_METHOD,
  isRequestDecorated,
  LIST_METHODS,
  NAMED_TEXT_READERS,
  NUMBER_METHODS,
  RAW_BODY_READER,
  readsInput,
  readsThroughHop,
  TEXT_FUNCTIONS,
} from './request-reads';
import { isRequestFieldParameter } from './request-taint';
import { ELEMENT_CALLBACKS } from './value-flow';

/*
 * Whether the file shows any route from the request to a value, for
 * `const { length } = x`, which the HTML rule accepts without seeing that `x`
 * is a list.
 *
 * `./request-count` answers for one exact path and trusts what it cannot
 * resolve. That suits `x.length`, which is nearly always a number. This walk
 * errs the other way: a function the file calls in a way it cannot tie to one
 * definition may return any of its arguments, and a write into an object
 * counts through every name the object may go by (`./object-cells`). It does
 * not keep the calls of a function apart, nor the order of statements.
 *
 * Trusted are only what the design of the rule asks for: a call into another
 * module, whatever it is given (`await db.search(req.query.q)`), a new list or
 * a string read for its own length, and the request fields the server fills.
 */

type Variable = TSESLint.Scope.Variable;
type CallNode = TSESTree.CallExpression | TSESTree.NewExpression;
type ClassNode = TSESTree.ClassDeclaration | TSESTree.ClassExpression;

/** A value to follow next. */
interface Step {
  readonly node: TSESTree.Node;
  /** The keys still to be read, cut to the first few. */
  readonly keys: Path;
  /** Text counts too, not only an object the requester built. */
  readonly text: boolean;
}

/** Any part of a value. */
const ANYWHERE: Path = [null];
/** Keys a step keeps. What is cut off reads as "any part". */
const MAX_KEYS = 8;
/** Steps one question may take before it is refused. */
const MAX_STEPS = 6000;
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
/** Clients whose result is the answer of another server, also under the name `req`. */
const HTTP_CLIENT = /^(?:fetch|got|axios|ky|superagent|undici)$/u;

function isClass(node: TSESTree.Node): node is ClassNode {
  return node.type === AST_NODE_TYPES.ClassDeclaration || node.type === AST_NODE_TYPES.ClassExpression;
}

function isCall(node: TSESTree.Node | undefined | null): node is CallNode {
  return node?.type === AST_NODE_TYPES.CallExpression || node?.type === AST_NODE_TYPES.NewExpression;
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
      return left.type === AST_NODE_TYPES.MemberExpression ? nameOf(left) : keyOf(left, false);
    }
    default:
      return fn.type === AST_NODE_TYPES.ArrowFunctionExpression ? null : (fn.id?.name ?? null);
  }
}

/** True for a function that runs when a property is written. */
function isSetter(fn: FunctionNode): boolean {
  const { parent } = fn;
  return (parent?.type === AST_NODE_TYPES.Property || parent?.type === AST_NODE_TYPES.MethodDefinition) && parent.kind === 'set';
}

/** `const [a, b] = [x, y]`, `const [a, b] = await Promise.all([x, y])`, and the same with `then(([a, b]) => ...)`. */
function isTakenApart(list: TSESTree.Node): boolean {
  let place = outermost(list);
  if (isCall(place.parent) && calledName(unwrap(place.parent.callee))?.root === 'Promise') {
    place = outermost(place.parent);
  }
  const user = place.parent;
  if (user?.type === AST_NODE_TYPES.MemberExpression && nameOf(user) === 'then') {
    const call = outermost(user).parent;
    const callback = isCall(call) ? call.arguments[0] : undefined;
    return callback !== undefined && isFunctionNode(callback) && parametersOf(callback)[0]?.type === AST_NODE_TYPES.ArrayPattern;
  }
  return user?.type === AST_NODE_TYPES.VariableDeclarator && user.id.type === AST_NODE_TYPES.ArrayPattern;
}

/** Every list together, or null when one is missing or there is none. */
function allOf(lists: readonly (readonly TSESTree.Node[] | null)[]): readonly TSESTree.Node[] | null {
  const found = lists.filter((list) => list !== null);
  return found.length === lists.length && lists.length > 0 ? found.flat() : null;
}

/** Answers, for one file, whether request data may reach a value. */
export class RequestRoutes {
  /** The steps of every question answered with no: nothing they lead to is the request's. */
  private readonly clean = new Map<TSESTree.Node | Variable | Cell, Set<string>>();
  private seen = new Map<TSESTree.Node | Variable | Cell, Set<string>>();
  private readonly open = new Map<Cell, readonly CallNode[]>();
  private known: ObjectCells | null = null;
  private pending: Step[] = [];
  private names: { readonly functions: Map<string, FunctionNode[]>; readonly calls: Map<string, CallNode[]> } | null = null;

  constructor(
    private readonly facts: CountFacts,
    /** True when a check shows the value to be a list or a string where it stands. */
    private readonly isProvenList: (node: TSESTree.Node) => boolean,
  ) {}

  /** Built for the first question: most files ask none. */
  private get cells(): ObjectCells {
    return (this.known ??= new ObjectCells(this.facts));
  }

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
      this.pending.push({ node: unwrap(node), keys: keys.length === 0 ? ANYWHERE : keys.slice(0, MAX_KEYS), text });
    }
  }

  /** Follows everything a value holds. */
  private all(node: TSESTree.Node | null | undefined): void {
    this.value(node, ANYWHERE, true);
  }

  private take(step: Step): boolean {
    const { node, keys, text } = step;
    if (this.visited(node, `${text ? 't' : 'c'}${JSON.stringify(keys)}`)) {
      return false;
    }
    this.written(step);
    return this.read(step);
  }

  /** Records a state. One seen before, in this question or in one answered with no, adds nothing. */
  private visited(at: TSESTree.Node | Variable | Cell, state: string): boolean {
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
        this.value(ownerOfThis(node), keys, text);
        this.named(keys[0] ?? null).forEach((fn) => this.value(fn, keys.slice(1), text));
        return readsThroughHop(keys, true);
      case AST_NODE_TYPES.MemberExpression: {
        const key = nameOf(node);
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
        if (this.cells.holdsFunction(node.tag)) {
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
    const isFixed = isTakenApart(node);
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
    return false;
  }

  /**
   * True for the request object, and for any name of one the file does not
   * show to hold something else for good, unless it is the answer of an HTTP
   * client.
   */
  private isRequest(node: TSESTree.Identifier): boolean {
    if (this.facts.isRequest(node)) {
      return true;
    }
    if (!this.facts.isNamedRequest(node)) {
      return false;
    }
    const source = this.facts.awaitedRequest(node);
    if (source === null) {
      return true;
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
    const params = parametersOf(fn);
    const index = params.findIndex((candidate) => isSelfOrAncestor(candidate, name));
    const param = params[index];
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
    // The functions of one cell that share a name share these calls.
    const cell = this.cells.cellOf(fn);
    if (!this.visited(cell, `argument${text ? 't' : 'c'}${JSON.stringify([functionName(fn), index, isRest, path])}`)) {
      this.callsOf(fn, cell).forEach((call) => this.argument(directCall(call).args, index, isRest, path, text));
    }
    if (isSetter(fn)) {
      const { parent } = fn;
      const owner = parent?.type === AST_NODE_TYPES.MethodDefinition ? parent.parent.parent : parent?.parent;
      this.cells
        .writesTo(this.cells.cellOf(owner as TSESTree.Node), functionName(fn))
        .forEach((write) => this.wrote(write, path, text));
    }
    const call = outermost(fn).parent;
    if (isCall(call) && call.callee !== outermost(fn) && this.cells.holdsFunction(call.callee)) {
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
      const calls = this.callsOf(fn, this.cells.cellOf(fn)).flatMap((call) => directCall(call).args);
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
    if (callee.type === AST_NODE_TYPES.MemberExpression && nameOf(callee) === 'bind') {
      this.value(callee.object, keys, text);
      args.forEach((argument) => this.all(argument.value));
      return false;
    }
    if (this.cells.holdsFunction(callee)) {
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
        holder.type === AST_NODE_TYPES.ArrayExpression || (holder.type === AST_NODE_TYPES.MemberExpression && nameOf(holder) === 'prototype');
      const object = self !== null && isBorrowed ? self : holder;
      if (this.isRequestValue(object)) {
        // `req.get('x')` and `c.req.query('q')` return a string, `request.query(sql)` the rows of a database.
        if (keys[0] === ENTRY_NAME) {
          return method === 'formData';
        }
        const isNamed = args.length > 0 && (NAMED_TEXT_READERS.has(method) || (method === 'param' && object.type === AST_NODE_TYPES.MemberExpression));
        return !isNamed || (text && method !== 'query') || (text && object.type === AST_NODE_TYPES.MemberExpression);
      }
      if (own && (LIST_METHODS.has(method) || STRING_METHODS.has(method))) {
        return false;
      }
      // The parameters of a callback in this file lead back to the list or the promise it runs on.
      const isShownFirst = args[0] !== undefined && this.facts.functionsOf(args[0].value).found.length > 0;
      const isMapped = object !== self && isShownFirst && (method === 'map' || method === 'flatMap' || method === 'then' || (method === 'reduce' && args.length > 1));
      if (method === 'reduce') {
        this.value(args[1]?.value, keys, text);
      }
      // `headers.get('accept')`, `form.get('q')`: a string or a file.
      const isNamedText = own && method === 'get' && args.length === 1;
      if (isNamedText) {
        // `map.get('items')` after `map.set('items', x)`.
        this.written({ node: object, keys: [null, ...keys], text });
      }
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
    if (keys[0] !== ENTRY_NAME || !DATA_PARSER.test(name)) {
      this.handedOn(step, node, name, method, args);
    }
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

  private isRequestValue(node: TSESTree.Node): boolean {
    return this.facts.isRequestValue(node) || (node.type === AST_NODE_TYPES.Identifier && this.isRequest(node));
  }

  private isEvent(node: TSESTree.Node): boolean {
    return this.isRequestValue(node) || (node.type === AST_NODE_TYPES.Identifier && node.name === 'event');
  }

  /** The function a plain name is bound to for good, one called where it is written, or the only one kept under a key. */
  private onlyFunction(callee: TSESTree.Node): FunctionNode | null {
    if (isFunctionNode(callee)) {
      return callee;
    }
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      return this.onlyMethod(callee);
    }
    const def = callee.type === AST_NODE_TYPES.Identifier ? this.onlyDefinition(callee) : null;
    const value = def?.type === 'FunctionName' ? def.node : this.initialValue(def);
    return value !== null && isFunctionNode(value) ? value : null;
  }

  /** The definition of a name nothing writes again. */
  private onlyDefinition(node: TSESTree.Identifier): TSESLint.Scope.Definition | null {
    const variable = this.facts.variable(node);
    const isWritten = variable?.references.some((reference) => reference.isWrite() && reference.init !== true) !== false;
    return isWritten || variable.defs.length !== 1 ? null : (variable.defs[0] ?? null);
  }

  private initialValue(def: TSESLint.Scope.Definition | null): TSESTree.Node | null {
    return def?.type === 'Variable' && def.node.id === def.name && def.node.init !== null ? unwrap(def.node.init) : null;
  }

  /** `repo.list` where `repo` is a literal or an instance of a class of the file, with one `list` nothing replaces. */
  private onlyMethod(callee: TSESTree.MemberExpression): FunctionNode | null {
    const object = unwrap(callee.object);
    const key = nameOf(callee);
    let value = object.type === AST_NODE_TYPES.Identifier ? this.initialValue(this.onlyDefinition(object)) : null;
    if (value?.type === AST_NODE_TYPES.NewExpression) {
      const made = unwrap(value.callee);
      const def = made.type === AST_NODE_TYPES.Identifier ? this.onlyDefinition(made) : null;
      value = def?.type === 'ClassName' ? def.node : null;
    }
    if (value === null || key === null || this.cells.writesTo(this.cells.cellOf(object), key).length > 0 || this.cells.cellOf(object).merged.length > 0) {
      return null;
    }
    const members =
      value.type === AST_NODE_TYPES.ObjectExpression
        ? value.properties.map((property) =>
            property.type === AST_NODE_TYPES.SpreadElement || property.kind !== 'init' ? null : { key: propertyKey(property), value: property.value },
          )
        : isClass(value) && value.superClass === null
          ? value.body.body.map((member) =>
              member.type === AST_NODE_TYPES.MethodDefinition && (member.kind === 'method' || member.kind === 'constructor')
                ? { key: keyOf(member.key, member.computed), value: member.value }
                : null,
            )
          : [null];
    const found = members.filter((member) => member?.key === key);
    const [only] = found;
    // An accessor, a spread, a field or a computed key may put another function there.
    const isKnown = found.length === 1 && members.every((member) => member !== null && member.key !== null);
    return isKnown && only?.value != null && isFunctionNode(only.value) ? only.value : null;
  }

  /* ---- writes into an object -------------------------------------------- */

  /** Follows what the file writes, through any name of the object, into the parts a step reads. */
  private written({ node, keys, text }: Step): void {
    if (keys.at(-1) === ENTRY_NAME) {
      return;
    }
    const holder = node.type === AST_NODE_TYPES.Identifier ? this.cells.globalHolder(node) : null;
    // A name nobody declares is a property of the global object.
    let cells = [holder ?? this.cells.cellOf(node)];
    const path = holder === null ? keys : [(node as TSESTree.Identifier).name, ...keys];
    path.forEach((key, index) => {
      const rest = path.slice(index + 1);
      const isLast = index === path.length - 1;
      cells = cells.flatMap((cell) => this.writtenTo(cell, key, rest, text, isLast));
    });
    if (path.at(-1) !== 'length') {
      this.writtenBelow(cells, text);
    }
  }

  /** Follows the writes to one key of an object. Returns the cells of that property, none when they were asked before. */
  private writtenTo(cell: Cell, key: Key, rest: Path, text: boolean, isLast: boolean): readonly Cell[] {
    if (this.visited(cell, `${text ? 't' : 'c'}${JSON.stringify([key === null ? null : plainKey(key), ...rest])}`)) {
      return [];
    }
    const isCount = isLast && key === 'length' && !text;
    for (const write of this.cells.writesTo(cell, key)) {
      if (isCount && write.stored === true) {
        continue;
      }
      if (!isCount) {
        this.wrote(write, rest, text);
        continue;
      }
      // `o[key] = value` is a count when the key can be `length`. A position in a list cannot.
      const names = write.computed === undefined ? [] : this.namesBehind(write.computed);
      if (write.computed !== undefined && names !== null) {
        names.forEach((collection) => this.value(collection, [ENTRY_NAME], true));
      } else {
        this.wrote(write, rest, text);
        this.all(write.computed);
      }
    }
    cell.merged.forEach(({ value, spread }) => this.value(value, spread ? fromList([key, ...rest]) : [key, ...rest], text));
    return this.cells.below(cell, key);
  }

  /** Follows everything written into the parts of an object, however deep. */
  private writtenBelow(cells: readonly Cell[], text: boolean): void {
    const pending = [...cells];
    for (let cell = pending.pop(); cell !== undefined; cell = pending.pop()) {
      this.writtenTo(cell, null, [], text, true).forEach((inner) => pending.push(inner));
    }
  }

  private wrote({ value, pattern, each, whole }: ObjectWrite, rest: Path, text: boolean): void {
    if (whole === true || rest.length === 0) {
      this.all(value);
      return;
    }
    const path = pattern === undefined ? rest : throughPattern(pattern.name, pattern.top, rest);
    this.value(value, path !== null && each === true ? fromList(path) : path, text);
  }

  /**
   * For a key that counts (a number, a loop counter, the position a list
   * method or `entries()` gives), the collections that would give a name
   * instead of a position if they were a form or headers. Null for any other key.
   */
  private namesBehind(key: TSESTree.Node, seen: ReadonlySet<Variable> = new Set()): readonly TSESTree.Node[] | null {
    const node = unwrap(key);
    switch (node.type) {
      case AST_NODE_TYPES.Literal:
        return isListIndex(String(node.value)) ? [] : null;
      case AST_NODE_TYPES.UpdateExpression:
        return [];
      case AST_NODE_TYPES.MemberExpression:
        return nameOf(node) === 'length' ? [] : null;
      case AST_NODE_TYPES.BinaryExpression:
        return ['-', '*', '/', '%'].includes(node.operator) ? [] : null;
      case AST_NODE_TYPES.Identifier: {
        const variable = this.facts.variable(node);
        if (variable === null || variable.defs.length !== 1 || seen.has(variable)) {
          return null;
        }
        return allOf([...this.positionsGiven(variable), ...this.positionsStored(variable, new Set([...seen, variable]))]);
      }
      default:
        return null;
    }
  }

  /** The lists whose methods call the function with a position under this parameter: `(item, i) => ...`. */
  private positionsGiven(variable: Variable): (readonly TSESTree.Node[] | null)[] {
    const [def] = variable.defs;
    if (def?.type !== 'Parameter' || !isFunctionNode(def.node)) {
      return [];
    }
    const index = parametersOf(def.node).indexOf(def.name as TSESTree.Parameter);
    const sites = this.facts.callSites(def.node);
    return sites.length === 0
      ? [null]
      : sites.map((site) =>
          site.kind === 'callback' && ((ELEMENT_CALLBACKS.has(site.method) && index === 1) || (site.method.startsWith('reduce') && index === 2))
            ? [site.receiver]
            : null,
        );
  }

  private positionsStored(variable: Variable, seen: ReadonlySet<Variable>): (readonly TSESTree.Node[] | null)[] {
    return this.facts.wholeStores(variable).map(({ value, pattern, each }) => {
      if (each !== true) {
        return pattern?.name === pattern?.top ? this.namesBehind(value, seen) : null;
      }
      // `for (const [i, item] of list.entries())`.
      const call = unwrap(value);
      const pair = pattern?.name.parent;
      const isFirst = pair?.type === AST_NODE_TYPES.ArrayPattern && pair === pattern?.top && pair.elements[0] === pattern.name;
      const callee = call.type === AST_NODE_TYPES.CallExpression && call.arguments.length === 0 ? unwrap(call.callee) : null;
      return isFirst && callee?.type === AST_NODE_TYPES.MemberExpression && nameOf(callee) === 'entries' ? [callee.object] : null;
    });
  }

  /* ---- names ------------------------------------------------------------ */

  /** The functions the file keeps under a name or a key. */
  private named(key: Key): readonly FunctionNode[] {
    return key === null ? [] : (this.index().functions.get(key) ?? []);
  }

  /** The calls of a name or a key the function goes by, and those of a value that may be any function of its cell. */
  private callsOf(fn: FunctionNode, cell: Cell): readonly CallNode[] {
    const name = functionName(fn);
    const byValue = cached(this.open, cell, () => cell.calls.filter((call) => this.onlyFunction(directCall(call).callee) === null));
    return [...(name === null ? [] : (this.index().calls.get(name) ?? [])), ...byValue];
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
          const name = callee.type === AST_NODE_TYPES.MemberExpression ? nameOf(callee) : keyOf(callee, false);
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
