import {
  findVariable,
  type FunctionNode,
  isFunctionNode,
  isSelfOrAncestor,
  variableOf,
} from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { propertyKey, returnedExpressions, unwrap } from './expressions';
import { isGuardedBefore } from './guards';
import { ARRAY_WRITERS, elementSources, isRequestFieldParameter } from './request-taint';
import { shadowingWiths, withMayShadow } from './utils';
import { ELEMENT_CALLBACKS, handlerRole, localFunction } from './value-flow';

/*
 * Whether the requester may choose the `length` or `size` property of a value,
 * for the HTML rule: `?items[length]=<img ...>` makes `req.query.items.length`
 * a string.
 *
 * This asks who built the OBJECT, not whether request text was used on the way
 * to it (`./request-taint`): `await db.search(req.query.q)` is a list the
 * database built, and `String(req.query.q)` is a string, whose `length` is a
 * number. So the walk keeps the path still to be read from the value it looks
 * at, starting with the count itself, and follows only what hands that part
 * on. Anything it does not know (another call, an import, a parameter nobody
 * in the file fills) is trusted, and running out of steps is not.
 *
 * Under a parser (`JSON.parse(x)`) the question changes to whether any text in
 * the value is the requester's, since the parser turns text into an object of
 * its writer's choosing. Reads carry that as `text`.
 *
 * Not followed: values passed through `this`, class fields, `res.locals`,
 * `req.session` or `ctx.state`, `Map` entries, `Reflect.get`,
 * `Object.defineProperty`, a parser reached through `call`, `apply`, `bind` or
 * another name, a method of an object or a class, and a function of another
 * module that returns its argument.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type CallNode = TSESTree.CallExpression | TSESTree.NewExpression;

/** The properties whose value is a number on a list, a string, a `Map` or a `Set`. */
export type CountKey = 'length' | 'size';

/** A property key, or null when it is only known at run time. */
type Key = string | null;
type Path = readonly Key[];

/** A call of a function in this file the walk went into. A parameter reads the argument of its own frame. */
interface Frame {
  readonly id: number;
  readonly call: TSESTree.CallExpression;
  readonly fn: FunctionNode;
  readonly up: Frame | null;
}

/** A part of a value to judge: what sits at `want` in the value of `node`. */
interface Read {
  readonly node: TSESTree.Node;
  /** The keys still to be read. Ends with the count key, except when `text` is set. */
  readonly want: Path;
  /** The part is parsed, so any request text in it counts. */
  readonly text: boolean;
  readonly frame: Frame | null;
}

/** A value written into a binding, or into a part of the object it holds. */
interface Store {
  readonly value: TSESTree.Node;
  /** Where in the binding's value it lands: `['a', 'b']` for `o.a.b = value`. */
  readonly to: Path;
  /** The last key of `to` is a position in a list (`o.push(value)`). */
  readonly listItem?: boolean;
  /** The last key of `to` when it is computed (`o[key] = value`). */
  readonly key?: TSESTree.Node;
  /** The destructuring that picks the binding out of the value: the bound name and the whole pattern. */
  readonly pattern?: { readonly name: TSESTree.Node; readonly top: TSESTree.Node };
  /** The binding takes each element of the value (`for (const x of value)`, `o.push(...value)`). */
  readonly each?: boolean;
  /** The value only adds text (`x += value`) or names keys (`for (x in value)`). */
  readonly textOnly?: boolean;
}

/** Where a function gets its arguments in this file: a call, or a method that calls it for each element. */
type CallSite =
  | { readonly kind: 'call'; readonly call: TSESTree.CallExpression }
  | { readonly kind: 'callback'; readonly receiver: TSESTree.Node; readonly settles: boolean };

/** Nest parameter decorators that bind request input. */
const REQUEST_DECORATORS: ReadonlySet<string> = new Set(['Body', 'Query', 'Param', 'Headers']);
const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'ctx']);
/** Keys that lead from one request object to another (`ctx.request`, `c.req`). */
const REQUEST_HOPS: ReadonlySet<string> = new Set(['req', 'request']);
/** Request fields and readers that hand over an object whose properties the requester names. */
const OBJECT_FIELDS: ReadonlySet<string> = new Set([
  'query',
  'params',
  'body',
  'headers',
  'cookies',
  'json',
  'parseBody',
  'valid',
  'param',
  'queries',
]);
/** Request fields and readers that hand over text, or a container of text: input only once it is parsed. */
const TEXT_FIELDS: ReadonlySet<string> = new Set([
  'url',
  'originalUrl',
  'nextUrl',
  'querystring',
  'rawBody',
  'text',
  'formData',
  'get',
  'header',
]);
/** Methods that read the request wherever the request object is held (`const { req } = c; req.json()`). */
const READER_METHODS: ReadonlySet<string> = new Set([
  'json',
  'parseBody',
  'valid',
  'param',
  'queries',
  'text',
  'formData',
  'get',
  'header',
]);
/** Readers that return a string (or a list of strings) when they are asked for one name. */
const NAMED_TEXT_READERS: ReadonlySet<string> = new Set(['query', 'queries', 'get', 'header']);
/** Methods that return a new list, whose own `length` is a number. */
const LIST_METHODS: ReadonlySet<string> = new Set([
  'map',
  'filter',
  'split',
  'slice',
  'concat',
  'flat',
  'flatMap',
  'reverse',
  'sort',
  'toSorted',
  'toReversed',
  'splice',
  'toSpliced',
]);
/** Methods that return one element of a list. */
const ELEMENT_METHODS: ReadonlySet<string> = new Set(['at', 'pop', 'shift', 'find', 'findLast']);
/** String methods whose result holds text of the receiver. */
const TEXT_METHODS: ReadonlySet<string> = new Set([
  'toString',
  'trim',
  'trimStart',
  'trimEnd',
  'substring',
  'substr',
  'replace',
  'replaceAll',
  'join',
  'normalize',
]);
/** Functions whose result holds the text of their arguments. */
const TEXT_FUNCTIONS: ReadonlySet<string> = new Set([
  'String',
  'decodeURIComponent',
  'decodeURI',
  'unescape',
  'atob',
  'URL',
  'URLSearchParams',
  'JSON.stringify',
  'Buffer.from',
]);
/** Functions that return a copy or a merge of their arguments, or write them into the first one. */
const MERGE_FUNCTIONS: ReadonlySet<string> = new Set([
  'assign',
  'merge',
  'mergeWith',
  'mergeDeep',
  'extend',
  'defaults',
  'defaultsDeep',
  'clone',
  'cloneDeep',
  'structuredClone',
  'freeze',
  'seal',
  'pick',
  'omit',
]);
/**
 * Parsers that return whatever object the text describes. A schema's `parse`,
 * a `decode` and a bare `parse` are not in it: what they return has the shape
 * the file asked for.
 */
const DATA_PARSER =
  /^(?:(?:json5?|superjson|qs|querystring|ya?ml)\.(?:parse|load|deserialize)|Object\.fromEntries|(?:\w+\.)?(?:\w*parse\w*json|\w*json\w*parse))$/iu;
/** Functions that read the body of the request they are given (`readBody(req)`). */
const BODY_READER = /^(?:read|parse|get)?(?:raw)?(?:body|json|form(?:data)?)$/iu;
/** Listener methods whose callback takes the chunks of a request body (`req.on('data', (chunk) => ...)`). */
const LISTENER_METHODS: ReadonlySet<string> = new Set(['on', 'once', 'addListener']);
const ASSIGNING_OPERATORS: ReadonlySet<string> = new Set(['=', '||=', '&&=', '??=']);
/** Globals the walk knows by name; a file that declares its own is not trusted under them. */
const KNOWN_GLOBALS: ReadonlySet<string> = new Set(['Array', 'Object', 'String']);
const LIST_INDEX = /^\d+$/u;
/** Reads one question may look at before it is refused. */
const MAX_READS = 2000;
/** Keys a path may hold. A longer one keeps its start and its end, so `n = n.next` in a loop comes to an end. */
const MAX_PATH = 8;

/**
 * True for the name of a parameter a Nest decorator binds to request input
 * (`@Body() dto`, `@Query() query = {}`): the decorator sits on the name, or
 * on its default-value pattern.
 */
export function isRequestDecorated(name: TSESTree.Node): boolean {
  const holders: TSESTree.Node[] = [name];
  if (name.parent?.type === AST_NODE_TYPES.AssignmentPattern) {
    holders.push(name.parent);
  }
  const decorated = holders.flatMap((holder) =>
    'decorators' in holder && Array.isArray(holder.decorators) ? (holder.decorators as TSESTree.Decorator[]) : [],
  );
  return decorated.some((decorator) => {
    const expression = unwrap(decorator.expression);
    const callee = expression.type === AST_NODE_TYPES.CallExpression ? unwrap(expression.callee) : expression;
    return callee.type === AST_NODE_TYPES.Identifier && REQUEST_DECORATORS.has(callee.name);
  });
}

/** The key a member reads: a name, or a string or number literal. */
function memberKey(node: TSESTree.MemberExpression): Key {
  if (!node.computed) {
    return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : null;
  }
  return node.property.type === AST_NODE_TYPES.Literal ? String(node.property.value) : null;
}

/** The path left inside an element of a list, or null when the path reads the list's own properties. */
function insideElement(want: Path): Path | null {
  const head = want[0];
  if (head === undefined) {
    return [];
  }
  return head === null || LIST_INDEX.test(head) ? want.slice(1) : null;
}

/** The same path with the element left open: any element of the list may be the one read. */
function anyElement(want: Path): Path | null {
  const inside = insideElement(want);
  return inside === null || want.length === 0 ? inside : [null, ...inside];
}

/** The path to an element's part from the list that holds it. A path that is empty means all text in the value. */
function fromList(want: Path): Path {
  return want.length === 0 ? want : [null, ...want];
}

/**
 * The path in a destructured value that ends up at `want` in the binding
 * `name` of the pattern `top`: `['a', '0', 'length']` for `length` of `x` in
 * `{ a: [x] }`. Null when it reads the length of a rest array.
 */
function throughPattern(name: TSESTree.Node, top: TSESTree.Node, want: Path): Path | null {
  let path = want;
  let current = name;
  while (current !== top && current.parent != null) {
    const parent: TSESTree.Node = current.parent;
    if (parent.type === AST_NODE_TYPES.Property && parent.value === current) {
      path = [propertyKey(parent), ...path];
    } else if (parent.type === AST_NODE_TYPES.ArrayPattern) {
      if (current.type === AST_NODE_TYPES.RestElement) {
        const rest = anyElement(path);
        if (rest === null) {
          return null;
        }
        path = rest;
      } else {
        path = [String(parent.elements.indexOf(current as TSESTree.DestructuringPattern)), ...path];
      }
    }
    current = parent;
  }
  return path;
}

/** The dotted name a call goes by, up to one step: `JSON.parse`, `merge`, `.toString` on a value without a name. */
function calledName(callee: TSESTree.Node): { readonly root: string | null; readonly method: string } | null {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return { root: null, method: callee.name };
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const method = memberKey(callee);
  const object = unwrap(callee.object);
  return method === null ? null : { root: object.type === AST_NODE_TYPES.Identifier ? object.name : '', method };
}

/** True when `node` is a member chain of fixed keys on a name or `this`, so two reads of it in one expression agree. */
function isFixedChain(node: TSESTree.Node): boolean {
  let current = node;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    if (memberKey(current) === null) {
      return false;
    }
    current = unwrap(current.object);
  }
  return current.type === AST_NODE_TYPES.Identifier || current.type === AST_NODE_TYPES.ThisExpression;
}

/** What the file says about its bindings and functions, each scanned once. */
class FileFacts {
  private readonly requests = new Map<Variable, boolean>();
  private readonly stored = new Map<Variable, readonly Store[]>();
  private readonly elements = new Map<Variable, ReturnType<typeof elementSources>>();
  private readonly returned = new Map<FunctionNode, readonly TSESTree.Node[]>();
  private readonly called = new Map<FunctionNode, readonly CallSite[]>();

  constructor(readonly sourceCode: SourceCode) {}

  variable(node: TSESTree.Identifier): Variable | null {
    return variableOf(node, this.sourceCode);
  }

  isGlobal(name: string, at: TSESTree.Node): boolean {
    const variable = findVariable(this.sourceCode.getScope(at), name);
    return (variable === null || variable.defs.length === 0) && !withMayShadow(at, variable);
  }

  /** True when the name is the request object: by its name, or as the first parameter of a route handler. */
  isRequest(node: TSESTree.Node): boolean {
    if (node.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    if (REQUEST_NAMES.has(node.name)) {
      return true;
    }
    const variable = this.variable(node);
    return variable !== null && cached(this.requests, variable, () => handlerRole(node, this.sourceCode) === 'request');
  }

  elementSources(variable: Variable): ReturnType<typeof elementSources> {
    return cached(this.elements, variable, () => elementSources(variable));
  }

  returnsOf(fn: FunctionNode): readonly TSESTree.Node[] {
    return cached(this.returned, fn, () => returnedExpressions(fn));
  }

  storesOf(variable: Variable): readonly Store[] {
    return cached(this.stored, variable, () =>
      variable.references.flatMap((reference) => (reference.isWrite() ? writesOf(reference) : partWritesOf(reference.identifier))),
    );
  }

  /** The calls of a named function in this file, and the methods it is handed to as a callback. */
  callSites(fn: FunctionNode): readonly CallSite[] {
    return cached(this.called, fn, () => {
      const declared =
        fn.type === AST_NODE_TYPES.FunctionDeclaration
          ? fn.id
          : fn.parent.type === AST_NODE_TYPES.VariableDeclarator && fn.parent.init === fn
            ? fn.parent.id
            : null;
      if (declared?.type !== AST_NODE_TYPES.Identifier) {
        return [];
      }
      const variable = findVariable(this.sourceCode.getScope(fn.parent), declared);
      return (variable?.references ?? []).flatMap((reference): CallSite[] => {
        const call = reference.identifier.parent;
        if (call.type !== AST_NODE_TYPES.CallExpression) {
          return [];
        }
        if (call.callee === reference.identifier) {
          return [{ kind: 'call', call }];
        }
        const callee = unwrap(call.callee);
        const method = callee.type === AST_NODE_TYPES.MemberExpression ? memberKey(callee) : null;
        const settles = method === 'then';
        return callee.type === AST_NODE_TYPES.MemberExpression &&
          call.arguments[0] === reference.identifier &&
          (settles || ELEMENT_CALLBACKS.has(method ?? ''))
          ? [{ kind: 'callback', receiver: callee.object, settles }]
          : [];
      });
    });
  }
}

function cached<K, V>(cache: Map<K, V>, key: K, compute: () => V): V {
  const known = cache.get(key);
  if (known !== undefined) {
    return known;
  }
  const value = compute();
  cache.set(key, value);
  return value;
}

/** What a write to a whole binding gives it: a declaration, an assignment, a default value, a loop. */
function writesOf(reference: TSESLint.Scope.Reference): Store[] {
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
      return ASSIGNING_OPERATORS.has(parent.operator) ? [{ value, to: [], pattern: { name, top: parent.left } }] : [];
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

/** What a read of a binding writes into the object it holds: `o.a = x`, `o.list.push(x)`, `Object.assign(o, x)`. */
function partWritesOf(identifier: TSESTree.Node): Store[] {
  const to: Key[] = [];
  let holder = identifier;
  let key: TSESTree.Node | undefined;
  for (let parent = holder.parent; parent != null; parent = holder.parent) {
    if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === holder) {
      const name = memberKey(parent);
      to.push(name);
      key = name === null ? parent.property : undefined;
    } else if (unwrap(parent) !== unwrap(holder)) {
      break;
    }
    holder = parent;
  }
  const user = holder.parent;
  if (user?.type === AST_NODE_TYPES.AssignmentExpression && user.left === holder && to.length > 0) {
    if (user.operator === '+=') {
      return [{ value: user.right, to, key, textOnly: true }];
    }
    return ASSIGNING_OPERATORS.has(user.operator) ? [{ value: user.right, to, key }] : [];
  }
  if (user?.type !== AST_NODE_TYPES.CallExpression) {
    return [];
  }
  const stored = (argument: TSESTree.CallExpressionArgument, path: Path, listItem: boolean): Store =>
    argument.type === AST_NODE_TYPES.SpreadElement
      ? { value: argument.argument, to: path, listItem, each: true }
      : { value: argument, to: path, listItem };
  if (user.callee === holder) {
    return to.length > 0 && ARRAY_WRITERS.has(to.at(-1) ?? '')
      ? user.arguments.map((argument) => stored(argument, [...to.slice(0, -1), null], true))
      : [];
  }
  return user.arguments[0] === holder && MERGE_FUNCTIONS.has(calledName(unwrap(user.callee))?.method ?? '')
    ? user.arguments.slice(1).map((argument) => stored(argument, to, false))
    : [];
}

/** One question: a walk over everything the wanted part may be. */
class CountWalk {
  private readonly pending: Read[] = [];
  private readonly seen = new Map<TSESTree.Node | Variable, Set<string>>();
  private frames = 0;

  constructor(
    private readonly facts: FileFacts,
    private readonly isNumber: (value: TSESTree.Node) => boolean,
    /** Asks whether a value is proven to be a list or a string where it is read; null when no proof is wanted. */
    private readonly isProvenList: ((node: TSESTree.Node) => boolean) | null,
  ) {}

  /** True when the requester may choose `object[key]`, or the walk runs out of steps. */
  reaches(object: TSESTree.Node, key: CountKey): boolean {
    this.follow(object, [key], false, null);
    let steps = 0;
    for (let read = this.pending.pop(); read !== undefined; read = this.pending.pop()) {
      steps += 1;
      if (steps > MAX_READS) {
        return true;
      }
      // The caller asks for the proof of the object itself: it holds for one read, the rest for the binding.
      if (this.step(read, steps === 1)) {
        return true;
      }
    }
    return false;
  }

  private follow(
    node: TSESTree.Node | null | undefined,
    want: Path | null,
    text: boolean,
    frame: Frame | null,
  ): void {
    if (node == null || want === null) {
      return;
    }
    const path = want.length > MAX_PATH ? [...want.slice(0, MAX_PATH - 2), null, want.at(-1) as Key] : want;
    this.pending.push({ node: unwrap(node), want: path, text, frame });
  }

  /** Follows the same part of another value. */
  private pass(read: Read, node: TSESTree.Node | null | undefined, want: Path | null = read.want): void {
    this.follow(node, want, read.text, read.frame);
  }

  /** Follows a call argument, or the elements a spread one lays out. */
  private passArgument(read: Read, argument: TSESTree.CallExpressionArgument | undefined, want: Path | null = read.want): void {
    if (argument?.type === AST_NODE_TYPES.SpreadElement) {
      this.pass(read, argument.argument, want === null ? null : fromList(want));
    } else {
      this.pass(read, argument, want);
    }
  }

  /** Follows all the text of a value. */
  private passText(read: Read, node: TSESTree.Node | null | undefined): void {
    this.follow(node, [], true, read.frame);
  }

  /** Records the state. A state seen before adds nothing: what it leads to is already followed. */
  private visited(at: TSESTree.Node | Variable, read: Read): boolean {
    const state = `${String(read.frame?.id ?? 0)}${read.text ? 't' : 'c'}${JSON.stringify(read.want)}`;
    const states = cached(this.seen, at, () => new Set<string>());
    if (states.has(state)) {
      return true;
    }
    states.add(state);
    return false;
  }

  /** Follows one read a step on. True when the part it reads is the requester's. */
  private step(read: Read, first: boolean): boolean {
    const { node, want, text } = read;
    if (this.visited(node, read)) {
      return false;
    }
    if (!first && !text && want.length === 1 && want[0] === 'length' && this.isProvenList?.(node) === true) {
      return false;
    }
    switch (node.type) {
      case AST_NODE_TYPES.Identifier:
        return this.identifier(read, node);
      case AST_NODE_TYPES.ThisExpression:
        return readsThroughHop(want, text);
      case AST_NODE_TYPES.MemberExpression: {
        const key = memberKey(node);
        if (key !== 'length') {
          this.pass(read, node.object, [key, ...want]);
        }
        return false;
      }
      case AST_NODE_TYPES.LogicalExpression:
        if (node.operator !== '&&') {
          this.pass(read, node.left);
        }
        this.pass(read, node.right);
        return false;
      case AST_NODE_TYPES.ConditionalExpression:
        this.pass(read, node.consequent);
        this.pass(read, node.alternate);
        return false;
      case AST_NODE_TYPES.SequenceExpression:
        this.pass(read, node.expressions.at(-1));
        return false;
      case AST_NODE_TYPES.AssignmentExpression:
        if (text || ASSIGNING_OPERATORS.has(node.operator)) {
          this.pass(read, node.right);
        }
        return false;
      case AST_NODE_TYPES.TemplateLiteral:
        // A string: its own length is a number, and only a parser reads into it.
        if (text) {
          node.expressions.forEach((expression) => this.passText(read, expression));
        }
        return false;
      case AST_NODE_TYPES.BinaryExpression:
        if (text && node.operator === '+') {
          this.passText(read, node.left);
          this.passText(read, node.right);
        }
        return false;
      case AST_NODE_TYPES.ArrayExpression:
        this.arrayLiteral(read, node);
        return false;
      case AST_NODE_TYPES.ObjectExpression:
        return this.objectLiteral(read, node);
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
        return this.call(read, node);
      default:
        return false;
    }
  }

  private arrayLiteral(read: Read, node: TSESTree.ArrayExpression): void {
    const inside = insideElement(read.want);
    if (inside === null) {
      return;
    }
    const head = read.want[0];
    const spread = node.elements.some((element) => element?.type === AST_NODE_TYPES.SpreadElement);
    if (head != null && !spread) {
      this.pass(read, node.elements[Number(head)], inside);
      return;
    }
    for (const element of node.elements) {
      if (element !== null) {
        this.passArgument(read, element, inside);
      }
    }
  }

  private objectLiteral(read: Read, node: TSESTree.ObjectExpression): boolean {
    const { want, text } = read;
    const head = want[0];
    // The last property under a name wins, over the spreads before it too.
    const own = node.properties.reduce(
      (last, property, index) =>
        head != null && property.type === AST_NODE_TYPES.Property && property.kind !== 'set' && propertyKey(property) === head
          ? index
          : last,
      -1,
    );
    const isCount = !text && want.length === 1;
    for (const property of node.properties.slice(Math.max(own, 0))) {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        this.pass(read, property.argument);
        continue;
      }
      const key = propertyKey(property);
      const values =
        property.kind === 'get' && isFunctionNode(property.value) ? this.facts.returnsOf(property.value) : [property.value];
      if (head != null && key !== null && key !== head) {
        if (own === -1 && key === '__proto__' && !property.computed && !property.shorthand) {
          this.pass(read, property.value);
        }
      } else if (!isCount) {
        values.forEach((value) => this.pass(read, value, want.slice(1)));
      } else if (property.kind !== 'set' && values.some((value) => !this.isNumber(value))) {
        if (key !== null) {
          return true;
        }
        // `{ [name]: value }` is a count only for a name the requester picks.
        this.passText(read, property.key);
      }
    }
    return false;
  }

  /* ---- bindings ------------------------------------------------------- */

  private identifier(read: Read, node: TSESTree.Identifier): boolean {
    const { want, text } = read;
    const variable = this.facts.variable(node);
    for (const statement of shadowingWiths(node, variable)) {
      this.pass(read, statement.object, [node.name, ...want]);
    }
    if (this.facts.isRequest(node)) {
      return readsInput(want, text);
    }
    if (readsThroughHop(want, text)) {
      return true;
    }
    if (variable === null || this.visited(variable, read)) {
      return false;
    }
    const def = variable.defs[0];
    if (def?.type === 'Parameter' && isFunctionNode(def.node) && this.parameter(read, variable, def.name, def.node)) {
      return true;
    }
    this.facts.storesOf(variable).forEach((store) => this.store(read, store));
    return false;
  }

  private parameter(read: Read, variable: Variable, name: TSESTree.Node, fn: FunctionNode): boolean {
    if (isRequestDecorated(name)) {
      return true;
    }
    const index = fn.params.findIndex((candidate) => isSelfOrAncestor(candidate, name));
    const param = fn.params[index];
    const path = param === undefined ? null : throughPattern(name, param, read.want);
    if (param === undefined || path === null) {
      return false;
    }
    const isRest = param.type === AST_NODE_TYPES.RestElement;
    let frame = read.frame;
    while (frame !== null && frame.fn !== fn) {
      frame = frame.up;
    }
    if (frame !== null) {
      this.argument({ ...read, want: path, frame: frame.up }, frame.call, index, isRest);
      return false;
    }
    const sites = this.facts.callSites(fn);
    // `({ body }, res) => ...` reads like a handler, unless the file itself calls it (`table({ headers, rows })`).
    if (sites.length === 0 && isRequestFieldParameter(variable) && path[0] !== 'file' && path[0] !== 'files') {
      return true;
    }
    const sources = this.facts.elementSources(variable);
    const call = fn.parent;
    const callee = call.type === AST_NODE_TYPES.CallExpression ? unwrap(call.callee) : null;
    const method = callee?.type === AST_NODE_TYPES.MemberExpression ? memberKey(callee) : null;
    sources?.exact.forEach((element) => this.pass(read, element, path));
    for (const holder of sources?.parts ?? []) {
      // The start value of a `reduce` comes with its callback, which is no value to read.
      if (!isFunctionNode(holder)) {
        this.pass(read, holder, method === 'then' ? path : fromList(path));
      }
    }
    if (
      read.text &&
      callee?.type === AST_NODE_TYPES.MemberExpression &&
      LISTENER_METHODS.has(method ?? '') &&
      this.facts.isRequest(unwrap(callee.object))
    ) {
      return true;
    }
    for (const site of sites) {
      if (site.kind === 'call') {
        this.argument({ ...read, want: path, frame: null }, site.call, index, isRest);
      } else if (index === 0 && !isRest) {
        this.follow(site.receiver, site.settles ? path : fromList(path), read.text, null);
      }
    }
    return false;
  }

  /** Follows what a call gives the parameter at `index`, or the list a rest parameter collects from there on. */
  private argument(read: Read, call: TSESTree.CallExpression, index: number, isRest: boolean): void {
    const inside = isRest ? insideElement(read.want) : read.want;
    if (inside === null) {
      return;
    }
    const head = read.want[0];
    const position = !isRest ? index : head == null ? null : index + Number(head);
    const spread = call.arguments.findIndex((argument) => argument.type === AST_NODE_TYPES.SpreadElement);
    if (position !== null && (spread === -1 || position < spread)) {
      this.pass(read, call.arguments[position], inside);
      return;
    }
    // From a spread on, or for an open position, any later argument may be the one.
    call.arguments
      .slice(spread === -1 ? index : Math.min(spread, index))
      .forEach((argument) => this.passArgument(read, argument, inside));
  }

  /** Follows a value stored in a binding, when it lands where the wanted part is read from. */
  private store(read: Read, store: Store): void {
    const { want, text } = read;
    const { to, value } = store;
    if (store.textOnly === true && to.length === 0) {
      if (text) {
        this.passText(read, value);
      }
      return;
    }
    for (let index = 0; index < to.length; index += 1) {
      const wanted = want[index];
      if (wanted === undefined) {
        // Text read from the whole object holds the text of its parts.
        if (text) {
          this.passText(read, value);
        }
        return;
      }
      const written = to[index] as Key;
      const isListItem = store.listItem === true && index === to.length - 1;
      if ((wanted !== null && written !== null && wanted !== written) || (isListItem && insideElement([wanted]) === null)) {
        return;
      }
    }
    if (!text && want.length === to.length) {
      if (to.at(-1) !== null) {
        // Often a tally kept from a query (`stats.size = await db.count()`), so only request text counts.
        this.passText(read, value);
      } else if (store.textOnly !== true && !this.isNumber(value)) {
        // `o[name] = value` is a count only for a name the requester picks.
        this.passText(read, store.key);
      }
      return;
    }
    const rest = want.slice(to.length);
    const path = store.pattern === undefined ? rest : throughPattern(store.pattern.name, store.pattern.top, rest);
    if (store.textOnly !== true || text) {
      this.pass(read, value, path !== null && store.each === true ? fromList(path) : path);
    }
  }

  /* ---- calls ---------------------------------------------------------- */

  private call(read: Read, node: CallNode): boolean {
    const { want, text } = read;
    const callee = unwrap(node.callee);
    if (node.type === AST_NODE_TYPES.CallExpression) {
      const fn = localFunction(callee, this.facts.sourceCode);
      if (fn !== null) {
        this.enter(read, node, fn);
        return false;
      }
    }
    const called = calledName(callee);
    if (called === null) {
      return false;
    }
    const { root, method } = called;
    const known = root ?? method;
    if (KNOWN_GLOBALS.has(known) && !this.facts.isGlobal(known, node)) {
      return true;
    }
    const args = node.arguments;
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const object = unwrap(callee.object);
      if (READER_METHODS.has(method) || this.isRequestValue(object)) {
        // `req.get('x')` and `c.req.query('q')` return a string. `request.query(sql)` of a database client has rows.
        const isString = NAMED_TEXT_READERS.has(method) && (args.length > 0 || method === 'get' || method === 'header');
        if (!isString || (text && want.length === 0)) {
          this.pass(read, callee);
        }
      }
      if (this.method(read, object, root, method, args)) {
        return false;
      }
    } else if (!this.facts.isRequest(callee)) {
      // `const { json } = req; await json()`.
      this.pass(read, callee);
    }
    if (MERGE_FUNCTIONS.has(method)) {
      args.forEach((argument) => this.passArgument(read, argument));
      return false;
    }
    const name = root === null || root === '' ? method : `${root}.${method}`;
    if (DATA_PARSER.test(name)) {
      this.parsed(read, args[0]);
      return false;
    }
    if (name === 'url.parse') {
      // Only `url.parse(x, true).query` is an object the text describes; every other part is a string.
      if (text || (args.length > 1 && want.length > 1 && (want[0] === null || want[0] === 'query'))) {
        this.passText(read, args[0]);
      }
      return false;
    }
    if (TEXT_FUNCTIONS.has(name)) {
      if (text) {
        args.forEach((argument) => this.passArgument(read, argument, []));
      }
      return false;
    }
    return BODY_READER.test(method) && args.some((argument) => this.facts.isRequest(unwrap(argument)));
  }

  /** True for the request object itself, by name or at the end of a chain (`c.req`, `ctx.request`). */
  private isRequestValue(node: TSESTree.Node): boolean {
    return node.type === AST_NODE_TYPES.MemberExpression
      ? REQUEST_HOPS.has(memberKey(node) ?? '')
      : this.facts.isRequest(node);
  }

  /** Follows what a function of this file returns. A call already entered adds nothing: it is a recursion. */
  private enter(read: Read, call: TSESTree.CallExpression, fn: FunctionNode): void {
    for (let frame = read.frame; frame !== null; frame = frame.up) {
      if (frame.call === call) {
        return;
      }
    }
    this.frames += 1;
    const entered: Frame = { id: this.frames, call, fn, up: read.frame };
    this.facts.returnsOf(fn).forEach((value) => this.follow(value, read.want, read.text, entered));
  }

  /** Follows a parser's argument: the text decides everything about the object. */
  private parsed(read: Read, argument: TSESTree.CallExpressionArgument | undefined): void {
    const source = argument === undefined ? null : unwrap(argument);
    const inner = source?.type === AST_NODE_TYPES.CallExpression ? calledName(unwrap(source.callee)) : null;
    if (source?.type === AST_NODE_TYPES.CallExpression && inner?.root === 'JSON' && inner.method === 'stringify') {
      // `JSON.parse(JSON.stringify(x))` is a copy of `x`.
      this.passArgument(read, source.arguments[0]);
      return;
    }
    this.passText(read, argument?.type === AST_NODE_TYPES.SpreadElement ? argument.argument : argument);
  }

  /** Follows the result of a method known by name. False when the method is not one of them. */
  private method(
    read: Read,
    object: TSESTree.Node,
    root: string | null,
    method: string,
    args: readonly TSESTree.CallExpressionArgument[],
  ): boolean {
    const { want, text } = read;
    if (root === 'Object' && (method === 'keys' || method === 'values' || method === 'entries')) {
      this.objectList(read, method, args[0]);
      return true;
    }
    if (root === 'Array' && method === 'from') {
      this.passArgument(read, args[0], anyElement(want));
      return true;
    }
    if (root === 'Array' && method === 'of') {
      args.forEach((argument) => this.passArgument(read, argument, insideElement(want)));
      return true;
    }
    if (root === 'Promise') {
      const settled = method === 'allSettled' && want[1] === 'value' ? [want[0] as Key, ...want.slice(2)] : want;
      this.passArgument(read, args[0], method === 'race' || method === 'any' ? fromList(want) : settled);
      return true;
    }
    if (LIST_METHODS.has(method)) {
      this.listResult(read, object, method, args);
      return true;
    }
    if (ELEMENT_METHODS.has(method)) {
      this.pass(read, object, fromList(want));
      return true;
    }
    if (method === 'then' || method === 'catch' || method === 'finally') {
      const callback = method === 'then' && args[0] !== undefined ? localFunction(args[0], this.facts.sourceCode) : null;
      if (callback === null) {
        this.pass(read, object);
      } else {
        this.facts.returnsOf(callback).forEach((value) => this.pass(read, value));
      }
      return true;
    }
    if (text && TEXT_METHODS.has(method)) {
      this.passText(read, object);
      return true;
    }
    return false;
  }

  /** Follows into the list `Object.keys`, `Object.values` or `Object.entries` makes of an object. */
  private objectList(read: Read, method: string, argument: TSESTree.CallExpressionArgument | undefined): void {
    const inside = insideElement(read.want);
    if (inside === null) {
      return;
    }
    if (inside.length === 0) {
      this.passArgument(read, argument, []);
      return;
    }
    const isEntry = method === 'entries' && inside[0] !== '0';
    const path = method === 'values' ? inside : isEntry ? inside.slice(1) : null;
    // A key is a string, whose length is a number.
    if (path !== null && (read.text || path.length > 0)) {
      this.passArgument(read, argument, [null, ...path]);
    } else if (read.text) {
      this.passArgument(read, argument, []);
    }
  }

  /** Follows into the list an array method returns: the callback's results for `map`, the receiver's elements for the rest. */
  private listResult(
    read: Read,
    object: TSESTree.Node,
    method: string,
    args: readonly TSESTree.CallExpressionArgument[],
  ): void {
    const inside = insideElement(read.want);
    const any = anyElement(read.want);
    if (inside === null) {
      return;
    }
    const callback =
      (method === 'map' || method === 'flatMap') && args[0] !== undefined
        ? localFunction(args[0], this.facts.sourceCode)
        : null;
    if (callback === null) {
      this.pass(read, object, any);
    } else {
      this.facts.returnsOf(callback).forEach((value) => {
        this.pass(read, value, inside);
        if (method === 'flatMap') {
          this.pass(read, value, any);
        }
      });
    }
    if (method === 'concat') {
      for (const argument of args) {
        // An array argument is laid out, any other becomes an element.
        this.passArgument(read, argument, inside);
        this.passArgument(read, argument, any);
      }
    }
  }
}

/** True when a path read off the request object holds input: an object the requester fills, or text about to be parsed. */
function readsInput(want: Path, text: boolean): boolean {
  const key = want.find((candidate) => candidate === null || !REQUEST_HOPS.has(candidate));
  if (key === undefined) {
    return false;
  }
  return key === null || OBJECT_FIELDS.has(key) || (text && TEXT_FIELDS.has(key));
}

/** True when a path goes through a request object held elsewhere and on to a named input field (`c.req.query`). */
function readsThroughHop(want: Path, text: boolean): boolean {
  const hop = want.findIndex((key) => key !== null && REQUEST_HOPS.has(key));
  return hop !== -1 && want[hop + 1] != null && readsInput(want.slice(hop), text);
}

/**
 * True when `test` shows a value `isValue` accepts to be an array or a string:
 * `Array.isArray(x)`, `typeof x === 'string'`. With `negated`, when the test
 * failing shows it.
 */
function showsList(
  test: TSESTree.Node,
  negated: boolean,
  isValue: (node: TSESTree.Node) => boolean,
  facts: FileFacts,
): boolean {
  const inner = unwrap(test);
  switch (inner.type) {
    case AST_NODE_TYPES.LogicalExpression:
      return (
        inner.operator === (negated ? '||' : '&&') &&
        (showsList(inner.left, negated, isValue, facts) || showsList(inner.right, negated, isValue, facts))
      );
    case AST_NODE_TYPES.UnaryExpression:
      return inner.operator === '!' && showsList(inner.argument, !negated, isValue, facts);
    case AST_NODE_TYPES.BinaryExpression:
      return (
        inner.operator === (negated ? '!==' : '===') &&
        inner.left.type === AST_NODE_TYPES.UnaryExpression &&
        inner.left.operator === 'typeof' &&
        inner.right.type === AST_NODE_TYPES.Literal &&
        inner.right.value === 'string' &&
        isValue(unwrap(inner.left.argument))
      );
    case AST_NODE_TYPES.CallExpression: {
      const called = calledName(unwrap(inner.callee));
      return (
        !negated &&
        called?.root === 'Array' &&
        called.method === 'isArray' &&
        facts.isGlobal('Array', inner) &&
        inner.arguments[0] !== undefined &&
        isValue(unwrap(inner.arguments[0]))
      );
    }
    default:
      return false;
  }
}

/** Answers, for one file, whether the requester may choose a count. */
export class RequestCounts {
  private readonly facts: FileFacts;
  /** Answers per binding and path. They hold for every read of the binding: a check before one read is asked apart. */
  private readonly answers = new Map<Variable, Map<string, boolean>>();

  constructor(
    sourceCode: SourceCode,
    /** True when a value written under the count's own name is a number, or as harmless as one. */
    private readonly isNumber: (value: TSESTree.Node) => boolean,
  ) {
    this.facts = new FileFacts(sourceCode);
  }

  /** True when `object[key]` may be a property the requester chose. */
  isChosen(object: TSESTree.Node, key: CountKey): boolean {
    const node = unwrap(object);
    return this.mayReach(node, key) && !(key === 'length' && this.isProvenList(node));
  }

  private mayReach(node: TSESTree.Node, key: CountKey): boolean {
    const path: Key[] = [key];
    let root = node;
    while (root.type === AST_NODE_TYPES.MemberExpression) {
      path.unshift(memberKey(root));
      root = unwrap(root.object);
    }
    const variable = root.type === AST_NODE_TYPES.Identifier ? this.facts.variable(root) : null;
    if (variable === null || withMayShadow(root, variable)) {
      return this.walk(node, key);
    }
    const answers = cached(this.answers, variable, () => new Map<string, boolean>());
    return cached(answers, JSON.stringify(path), () => this.walk(node, key));
  }

  private walk(node: TSESTree.Node, key: CountKey): boolean {
    // Most values never reach the request, so the checks around them are read only when one does.
    return (
      new CountWalk(this.facts, this.isNumber, null).reaches(node, key) &&
      (key === 'size' || new CountWalk(this.facts, this.isNumber, (value) => this.isProvenList(value)).reaches(node, key))
    );
  }

  /**
   * True when a check shows the value to be an array or a string where it is
   * read: one before the read of a `const`, which cannot change after it, or
   * the test of the `?:` a member chain is a branch of.
   */
  private isProvenList(node: TSESTree.Node): boolean {
    const { sourceCode } = this.facts;
    if (node.type === AST_NODE_TYPES.Identifier) {
      const variable = this.facts.variable(node);
      const def = variable?.defs[0];
      if (
        variable?.defs.length !== 1 ||
        def?.type !== 'Variable' ||
        def.parent.kind !== 'const' ||
        withMayShadow(node, variable)
      ) {
        return false;
      }
      const isValue = (candidate: TSESTree.Node): boolean =>
        candidate.type === AST_NODE_TYPES.Identifier && this.facts.variable(candidate) === variable;
      return isGuardedBefore(node, (test, negated) => showsList(test, negated, isValue, this.facts), sourceCode);
    }
    if (node.type !== AST_NODE_TYPES.MemberExpression || !isFixedChain(node)) {
      return false;
    }
    let branch: TSESTree.Node = node;
    while (branch.parent != null && unwrap(branch.parent) === node) {
      branch = branch.parent;
    }
    const choice = branch.parent;
    if (choice?.type !== AST_NODE_TYPES.ConditionalExpression || choice.test === branch) {
      return false;
    }
    const text = sourceCode.getText(node);
    return showsList(
      choice.test,
      choice.alternate === branch,
      (candidate) => candidate.type === AST_NODE_TYPES.MemberExpression && sourceCode.getText(candidate) === text,
      this.facts,
    );
  }
}
