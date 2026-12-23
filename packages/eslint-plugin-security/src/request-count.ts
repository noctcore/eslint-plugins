import {
  forEachDescendant,
  type FunctionNode,
  isFunctionNode,
  isSelfOrAncestor,
} from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import {
  type Argument,
  argumentsOwner,
  cached,
  type CallSite,
  CountFacts,
  directCall,
  isAssigning,
  MERGE_FUNCTIONS,
  ownerOfThis,
  parametersOf,
  type Store,
  type Target,
} from './count-facts';
import {
  ANY_KEYS,
  anyElement,
  calledName,
  ENTRY_NAME,
  fromList,
  insideElement,
  isOpen,
  type Key,
  memberKey,
  pastWrite,
  type Path,
  throughPattern,
  WHOLE_REQUEST,
} from './count-paths';
import { outermost, propertyKey, unwrap } from './expressions';
import { isGuardedBefore } from './guards';
import {
  BODY_READER,
  COPY_CALLS,
  COPY_FUNCTIONS,
  DATA_PARSER,
  DECODING_METHOD,
  ELEMENT_METHODS,
  FILLING_METHODS,
  isRequestDecorated,
  LIST_METHODS,
  NAMED_TEXT_READERS,
  NUMBER_METHODS,
  RAW_BODY_READER,
  READER_METHODS,
  readsInput,
  readsThroughHop,
  STREAM_METHODS,
  TEXT_FUNCTIONS,
} from './request-reads';
import { RequestRoutes } from './request-routes';
import { isRequestFieldParameter } from './request-taint';
import { shadowingWiths, withMayShadow } from './utils';
import { evalReaches, importedBinding, isReachableElsewhere } from './value-flow';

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
 * its writer's choosing. Reads carry that as `text`. There the receiver of any
 * method is followed (`x.toLowerCase()`, `x.match(re)[1]`), but the arguments
 * of an unknown call are not: `JSON.parse(await db.read(id))` is a record.
 *
 * Not followed: values passed through `this`, class fields, `res.locals`,
 * `req.session` or `ctx.state`, `Map` entries, `Reflect.get`,
 * `Object.defineProperty`, a parser under another name, and a function of
 * another module that returns its argument, called or passed by name. `const { length } = x` is held to
 * more, by a walk that follows every route it can see (`./request-routes`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type CallNode = TSESTree.CallExpression | TSESTree.NewExpression;

/** The properties whose value is a number on a list, a string, a `Map` or a `Set`. */
export type CountKey = 'length' | 'size';

/** A call of a function in this file the walk went into. A parameter reads the argument of its own frame. */
interface Frame {
  readonly id: number;
  readonly call: TSESTree.Node;
  readonly fn: FunctionNode;
  readonly args: readonly Argument[];
  readonly up: Frame | null;
}

/** A part of a value to judge: what sits at `want` in the value of `node`. */
interface Read {
  readonly node: TSESTree.Node;
  /** Only what is written through this name of the object counts, not the object itself. */
  readonly alias?: Variable;
  /** The keys still to be read. Ends with the count key, except when `text` is set. */
  readonly want: Path;
  /** The part is parsed, so any request text in it counts. */
  readonly text: boolean;
  readonly frame: Frame | null;
}

/** Globals the walk knows by name; a file that declares its own is not trusted under them. */
const KNOWN_GLOBALS: ReadonlySet<string> = new Set(['Array', 'Object', 'String']);
/**
 * Reads one question may look at, with the questions it asks on the way,
 * before it is refused. The answers for a binding are kept, those for a call
 * are not: N counts of `f(i)` with N returns in `f` take N times N reads, up
 * to this many each. So do N keys of one object read through N names of it, N
 * keys of one parameter with N callers, and N elements of a list written under
 * N unknown keys.
 */
const MAX_READS = 4000;
/** Keys a path may hold. A longer one keeps its start and its end, so `n = n.next` in a loop comes to an end. */
const MAX_PATH = 8;

/** Places a call is entered from in one question, before the next one adds nothing. */
const MAX_ENTRIES = 4;
/** The same for an object handed to a function that may write into it. */
const MAX_ALIAS_ENTRIES = 2;
/** Paths read from one binding in one question, before their middle is left open. */
const MAX_PATHS = 24;

/** One question: a walk over everything the wanted part may be. */
class CountWalk {
  private readonly pending: Read[] = [];
  private readonly seen = new Map<TSESTree.Node | Variable, Set<string>>();
  private readonly entered = new Map<TSESTree.Node, Frame[]>();
  private readonly paths = new Map<Variable, Map<number, Set<string>>>();
  private frames = 0;

  constructor(
    private readonly facts: CountFacts,
    private readonly isNumber: (value: TSESTree.Node) => boolean,
    /** Asks whether a value is proven to be a list or a string where it is read; null when no proof is wanted. */
    private readonly isProvenList: ((node: TSESTree.Node) => boolean) | null,
    /** Takes one step of the budget. False when it is spent. */
    private readonly spend: () => boolean,
  ) {}

  /** True when the requester may choose `object[key]`, or the walk runs out of steps. */
  reaches(object: TSESTree.Node, key: CountKey): boolean {
    this.follow(object, [key], false, null);
    let first = true;
    for (let read = this.pending.pop(); read !== undefined; read = this.pending.pop()) {
      // The caller asks for the proof of the object itself: it holds for one read, the rest for the binding.
      if (!this.spend() || this.step(read, first)) {
        return true;
      }
      first = false;
    }
    return false;
  }

  private follow(
    node: TSESTree.Node | null | undefined,
    want: Path | null,
    text: boolean,
    frame: Frame | null,
    alias?: Variable,
  ): void {
    if (node == null || want === null) {
      return;
    }
    const path = want.length > MAX_PATH ? [...want.slice(0, MAX_PATH - 2), ANY_KEYS, want.at(-1) as Key] : want;
    this.pending.push({ node: unwrap(node), want: path, text, frame, ...(alias === undefined ? {} : { alias }) });
  }

  /** Follows the same part of another value. */
  private pass(read: Read, node: TSESTree.Node | null | undefined, want: Path | null = read.want): void {
    this.follow(node, want, read.text, read.frame);
  }

  /** Follows an argument, or the elements a spread one lays out. */
  private passArgument(read: Read, argument: Argument | undefined, want: Path | null = read.want): void {
    if (argument !== undefined) {
      this.pass(read, argument.value, argument.spread && want !== null ? fromList(want) : want);
    }
  }

  /** Follows all the text of a value. */
  private passText(read: Read, node: TSESTree.Node | null | undefined): void {
    this.follow(node, [], true, read.frame);
  }

  /** Records the state. A state seen before adds nothing: what it leads to is already followed. */
  private visited(at: TSESTree.Node | Variable, read: Read): boolean {
    const mode = `${read.text ? 't' : 'c'}${read.alias === undefined ? '' : 'a'}`;
    const state = `${String(read.frame?.id ?? 0)}${mode}${JSON.stringify(read.want)}`;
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
    if (read.alias !== undefined) {
      return !this.visited(read.alias, read) && this.written(read, read.alias);
    }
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
        return readsThroughHop(want, text, true);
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
      case AST_NODE_TYPES.YieldExpression:
        // `const body = yield parse(request)`: the runner hands back what the promise gives.
        this.pass(read, node.argument);
        return false;
      case AST_NODE_TYPES.AssignmentExpression:
        if (text || isAssigning(node.operator)) {
          this.pass(read, node.right);
        }
        if (text && node.operator === '+=') {
          this.passText(read, node.left);
        }
        return false;
      case AST_NODE_TYPES.TemplateLiteral:
        // A string: its own length is a number, and only a parser reads into it.
        if (text) {
          node.expressions.forEach((expression) => this.passText(read, expression));
        }
        return false;
      case AST_NODE_TYPES.TaggedTemplateExpression: {
        const tag = calledName(unwrap(node.tag));
        if (text && tag?.root === 'String' && tag.method === 'raw') {
          this.passText(read, node.quasi);
        }
        return false;
      }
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
    if (head !== undefined && !isOpen(head) && !spread) {
      this.pass(read, node.elements[Number(head)], inside);
      return;
    }
    for (const element of node.elements) {
      if (element?.type === AST_NODE_TYPES.SpreadElement) {
        this.pass(read, element.argument, fromList(inside));
      } else {
        this.pass(read, element, inside);
      }
    }
  }

  private objectLiteral(read: Read, node: TSESTree.ObjectExpression): boolean {
    const { want, text } = read;
    const head = want[0] ?? null;
    if (head === ANY_KEYS && !text) {
      // The path was cut: the count may be read from any object nested in here.
      return true;
    }
    if (head === WHOLE_REQUEST) {
      return false;
    }
    // The last property under a name wins, over the spreads before it too.
    const own = node.properties.reduce(
      (last, property, index) =>
        !isOpen(head) &&
        property.type === AST_NODE_TYPES.Property &&
        property.kind !== 'set' &&
        propertyKey(property) === head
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
      if (!isOpen(head) && key !== null && key !== head) {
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
      return readsInput(want, text, true);
    }
    // h3 and Nitro hand the reader the event that holds the request: `readBody(event)`.
    if ((readsThroughHop(want, text, true) && this.facts.isContext(node)) || (want[0] === WHOLE_REQUEST && node.name === 'event')) {
      return true;
    }
    if (node.name === 'arguments' && (variable === null || variable.defs.length === 0)) {
      this.argumentsObject(read, node);
      return false;
    }
    if (variable === null) {
      return false;
    }
    const wants = cached(cached(this.paths, variable, () => new Map<number, Set<string>>()), read.frame?.id ?? 0, () => new Set<string>());
    wants.add(JSON.stringify(want));
    // `n = n.left || n.right || n.up` in a loop reads a new path in every round.
    return this.binding(wants.size > MAX_PATHS && want.length > 2 ? { ...read, want: [ANY_KEYS, want.at(-1) as Key] } : read, variable);
  }

  private binding(read: Read, variable: Variable): boolean {
    if (this.visited(variable, read)) {
      return false;
    }
    const def = variable.defs[0];
    if (def?.type === 'Parameter' && isFunctionNode(def.node) && this.parameter(read, variable, def.name, def.node)) {
      return true;
    }
    return this.facts.wholeStores(variable).some((store) => this.store(read, store)) || this.written(read, variable);
  }

  /** Follows what is written into the object a name holds, through that name and the others it goes by. */
  private written(read: Read, variable: Variable): boolean {
    for (const alias of this.facts.aliasesOf(variable)) {
      const rest = pastWrite(read.want, alias.at);
      if (rest === null || (rest === 'short' && !read.text)) {
        continue;
      }
      const { entered } = alias;
      const frame = entered === undefined ? read.frame : this.frame(read.frame, entered.call, entered.target, MAX_ALIAS_ENTRIES);
      if (entered !== undefined && frame === null) {
        continue;
      }
      const path = rest === 'short' || (read.text && rest.length === 0) ? [] : [...alias.under, ...rest];
      this.follow(alias.variable.defs[0]?.name, path, read.text, frame, alias.variable);
    }
    return this.facts.partStores(variable).some((store) => this.store(read, store));
  }

  private parameter(read: Read, variable: Variable, name: TSESTree.Node, fn: FunctionNode): boolean {
    const params = parametersOf(fn);
    const index = params.findIndex((candidate) => isSelfOrAncestor(candidate, name));
    const param = params[index];
    const path = param === undefined ? null : throughPattern(name, param, read.want);
    if (param === undefined || path === null) {
      return false;
    }
    if (isRequestDecorated(name, this.facts.sourceCode)) {
      return readsInput(['body', ...path], read.text);
    }
    const isRest = param.type === AST_NODE_TYPES.RestElement;
    const frame = frameOf(fn, read.frame);
    if (frame !== null) {
      this.argument({ ...read, frame: frame.up }, frame.args, index, isRest, path);
      return false;
    }
    const sites = this.facts.callSites(fn);
    // `({ body }, res) => ...` reads like a handler, unless the file itself calls it (`table({ headers, rows })`).
    const isCalled = sites.some((site) => site.kind === 'call' || site.kind === 'callback');
    if (!isCalled && isRequestFieldParameter(variable) && readsInput(path, read.text, true)) {
      return true;
    }
    sites.forEach((site) => this.site({ ...read, frame: null }, site, index, isRest, path));
    return false;
  }

  /** `arguments[0]` in a function: the list of everything it is called with. */
  private argumentsObject(read: Read, node: TSESTree.Node): void {
    const fn = argumentsOwner(node);
    if (fn === null) {
      return;
    }
    const frame = frameOf(fn, read.frame);
    if (frame !== null) {
      this.argument({ ...read, frame: frame.up }, frame.args, 0, true, read.want);
      return;
    }
    this.facts.callSites(fn).forEach((site) => this.site({ ...read, frame: null }, site, 0, true, read.want));
  }

  /** Follows what one place that calls a function gives its parameter at `index`. */
  private site(read: Read, site: CallSite, index: number, isRest: boolean, path: Path): void {
    switch (site.kind) {
      case 'call':
        this.argument(read, site.args, index, isRest, path);
        return;
      case 'listener':
        if (read.text) {
          this.passText(read, site.receiver);
        }
        return;
      case 'given':
        if (index > 0) {
          this.readBody(read, site.method, site.args);
        }
        return;
      case 'callback':
        if (!isRest) {
          this.callbackArgument(read, site, index, path);
          return;
        }
        // `(...all) => all[0]`: the arguments of the callback, from its position on.
        for (let position = index; position < index + 4; position += 1) {
          const inside = pastWrite(path, [String(position - index)]);
          if (inside !== null) {
            this.callbackArgument(read, site, position, inside === 'short' ? [] : inside);
          }
        }
    }
  }

  /** Follows what a list method, or `then`, hands its callback at `index`. */
  private callbackArgument(
    read: Read,
    site: Extract<CallSite, { kind: 'callback' }>,
    index: number,
    path: Path,
  ): void {
    const { receiver, method, call } = site;
    const [callback, start] = call.arguments;
    if (method === 'then') {
      this.pass(read, index === 0 ? receiver : null, path);
      return;
    }
    const isReduce = method === 'reduce' || method === 'reduceRight';
    const element = fromList(path);
    if (isReduce && index === 0) {
      // The start value (the first element without one), then what the callback returned before.
      this.pass(read, start ?? receiver, start === undefined ? element : path);
      if (callback !== undefined) {
        this.results(read, callback, path);
      }
    } else if (index === 0 || (index === 1 && (isReduce || method === 'sort' || method === 'toSorted'))) {
      this.pass(read, receiver, element);
    } else if (index === 1 && method === 'forEach' && read.text) {
      this.pass(read, receiver, [ENTRY_NAME]);
    } else if (index === (isReduce ? 3 : 2)) {
      this.pass(read, receiver, path);
    }
  }

  /** Follows what the functions a callback may be return. False when the file does not show them all. */
  private results(read: Read, callback: TSESTree.Node, want: Path | null): boolean {
    const targets = this.facts.functionsOf(callback);
    targets.found.forEach(({ fn }) => this.facts.returnsOf(fn).forEach((value) => this.pass(read, value, want)));
    return targets.complete;
  }

  /** Follows what a call gives the parameter at `index`, or the list a rest parameter collects from there on. */
  private argument(read: Read, args: readonly Argument[], index: number, isRest: boolean, path: Path): void {
    const inside = isRest ? insideElement(path) : path;
    if (inside === null) {
      return;
    }
    const head = path[0] ?? null;
    const position = !isRest ? index : isOpen(head) ? null : index + Number(head);
    const spread = args.findIndex((argument) => argument.spread);
    if (position !== null && (spread === -1 || position < spread)) {
      this.passArgument(read, args[position], inside);
      return;
    }
    // From a spread on, or for an open position, any later argument may be the one.
    args.slice(spread === -1 ? index : Math.min(spread, index)).forEach((argument) => this.passArgument(read, argument, inside));
  }

  /**
   * Follows a value stored in a binding, when it lands where the wanted part
   * is read from. True when it is the count itself and not shown to be a number.
   */
  private store(read: Read, store: Store): boolean {
    const { want, text } = read;
    const { to, value } = store;
    const rest = pastWrite(want, to, store.listItem);
    if (rest === null || (rest === 'short' && !text) || (want[0] === WHOLE_REQUEST && to.length > 0)) {
      return false;
    }
    if (rest === 'short' || text) {
      this.storedText(read, store, rest === 'short' ? [] : rest);
      return false;
    }
    if (rest.length > 0) {
      if (store.textOnly !== true) {
        this.stored(read, store, rest, false);
      }
      return false;
    }
    if (store.pattern === undefined && store.each !== true && this.isNumber(value)) {
      return false;
    }
    if (to.at(-1) === null) {
      // `o[name] = value` is a count only for a name the requester picks.
      this.passText(read, store.key);
      return false;
    }
    if (to.at(-1) === 'length') {
      return true;
    }
    // A `size` is often a tally kept from a query (`stats.size = await db.count()`), so only request text counts.
    this.storedText(read, store, []);
    return false;
  }

  private storedText(read: Read, store: Store, want: Path): void {
    if (store.textOnly === true) {
      this.passText(read, store.value);
    } else {
      this.stored(read, store, want, true);
    }
  }

  private stored(read: Read, store: Store, want: Path, text: boolean): void {
    const path = store.pattern === undefined ? want : throughPattern(store.pattern.name, store.pattern.top, want);
    this.follow(store.value, path !== null && store.each === true ? fromList(path) : path, text, read.frame);
  }

  /* ---- calls ---------------------------------------------------------- */

  private call(read: Read, node: CallNode): boolean {
    const { want, text } = read;
    const { callee, args, self } = directCall(node);
    const called = calledName(callee);
    const global = called?.root ?? called?.method ?? '';
    if (KNOWN_GLOBALS.has(global) && !this.facts.isGlobal(global, node)) {
      return true;
    }
    if (node.type === AST_NODE_TYPES.CallExpression) {
      const targets = this.facts.callTargets(node);
      targets.found.forEach((target) => this.enter(read, node, target));
      if (targets.complete) {
        return false;
      }
    }
    if (called === null) {
      if (callee.type === AST_NODE_TYPES.MemberExpression && this.facts.isRequestValue(unwrap(callee.object))) {
        this.pass(read, callee);
      }
      return false;
    }
    const { root, method } = called;
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const holder = unwrap(callee.object);
      const isBorrowed =
        holder.type === AST_NODE_TYPES.ArrayExpression ||
        (holder.type === AST_NODE_TYPES.MemberExpression && memberKey(holder) === 'prototype');
      const object = self !== null && isBorrowed ? self : holder;
      if (READER_METHODS.has(method) || this.facts.isRequestValue(object)) {
        // `req.get('x')` and `c.req.query('q')` return a string. `request.query(sql)` of a database client has rows.
        const isString =
          method === 'get' ||
          // The fields of a form are strings and files.
          (method === 'parseBody' && args.length === 0 && want.length > 1) ||
          (args.length > 0 &&
            (NAMED_TEXT_READERS.has(method) ||
              // Hono's `c.req.param('id')`. Express's `req.param('id')` looks in the body too.
              (method === 'param' && object.type === AST_NODE_TYPES.MemberExpression)));
        if (!isString || (text && (want.length === 0 || method !== 'query'))) {
          this.pass(read, callee);
        }
      }
      if (this.method(read, object, root, method, args)) {
        return false;
      }
      if (text && this.facts.isRequestValue(object) && STREAM_METHODS.has(method)) {
        this.passText(read, object);
      }
      if (text && want[0] !== ENTRY_NAME && !NUMBER_METHODS.has(method) && !this.facts.isRequestValue(object)) {
        this.passText(read, object);
      }
    } else if (!this.facts.isRequest(callee)) {
      // `const { json } = req; await json()`.
      this.pass(read, callee);
    }
    this.named(read, node, root === null || root === '' ? method : `${root}.${method}`, method, args);
    return false;
  }

  /** Follows the arguments of a function known by name. Any other call is trusted. */
  private named(read: Read, node: CallNode, name: string, method: string, args: readonly Argument[]): void {
    const { want, text } = read;
    const first = args[0];
    if (name === 'Promise' && node.type === AST_NODE_TYPES.NewExpression && first !== undefined) {
      // `new Promise((resolve) => ...)` settles with what `resolve` is called with.
      for (const { fn } of this.facts.functionsOf(first.value).found) {
        this.facts.callsOfParameter(fn, 0).forEach((site) => this.site(read, site, 0, false, want));
      }
    } else if ((name === 'Set' || name === 'Array') && first !== undefined) {
      if (name === 'Set') {
        this.passArgument(read, first, anyElement(want));
      } else {
        args.forEach((argument) => this.passArgument(read, argument, insideElement(want)));
      }
    } else if (MERGE_FUNCTIONS.has(method)) {
      args.forEach((argument) => this.passArgument(read, argument));
    } else if (COPY_FUNCTIONS.has(method) || COPY_CALLS.has(name)) {
      this.passArgument(read, first);
    } else if (method === 'get' && (name === '_.get' || this.isLodash(unwrap(node.callee)))) {
      // `_.get(req.body, 'items.tags')`.
      const path = args[1] === undefined ? null : staticPath(unwrap(args[1].value));
      if (path !== null) {
        this.passArgument(read, first, [...path, ...want]);
        this.passArgument(read, args[2]);
      }
    } else if (name === 'Object.fromEntries') {
      this.entriesObject(read, first);
    } else if (name === 'Response' || name === 'Request') {
      // `new Response(req.body).json()`.
      if (text || (want[0] != null && READER_METHODS.has(want[0]))) {
        this.passText(read, first?.value);
      }
    } else if (name === 'cookie.parse' || name === 'querystring.parse' || (method === 'parse' && this.isQuerystring(node))) {
      // The requester names the cookies and the parameters, and each is a string or a list of strings.
      if (text || want.length === 1) {
        this.passText(read, first?.value);
      }
    } else if (DATA_PARSER.test(name)) {
      this.parsed(read, first);
    } else if (name === 'url.parse') {
      // The requester names the entries of `url.parse(x, true).query`; they and every other part are strings.
      if (text || (args.length > 1 && want.length === 2 && (want[0] === null || want[0] === 'query'))) {
        this.passText(read, first?.value);
      }
    } else if (name === 'Buffer' || name === 'Buffer.from' || (text && DECODING_METHOD.test(method))) {
      // The other arguments say how to decode: an encoding, a key.
      if (text) {
        this.passArgument(read, first, []);
      }
    } else if (TEXT_FUNCTIONS.has(name)) {
      if (text) {
        args.forEach((argument) => this.passArgument(read, argument, []));
      }
    } else if (name === 'once' || name === 'events.once') {
      // `const [chunk] = await once(req, 'data')`.
      if (text) {
        this.passText(read, first?.value);
      }
    } else if (method === 'exec') {
      this.executed(read, node, first);
    } else {
      this.readBody(
        read,
        method,
        args.map(({ value }) => value),
      );
    }
  }

  /** True for a name bound to a function of lodash: `import get from 'lodash/get'`, `import { get } from 'lodash-es'`. */
  private isLodash(callee: TSESTree.Node): boolean {
    const binding = callee.type === AST_NODE_TYPES.Identifier ? importedBinding(callee, this.facts.sourceCode) : null;
    return binding !== null && /^lodash(?:-es|\.get)?(?:\/|$)/u.test(binding.module);
  }

  /** True for a call on Node's `querystring`, whatever the file calls it. */
  private isQuerystring(node: CallNode): boolean {
    const callee = unwrap(node.callee);
    const object = callee.type === AST_NODE_TYPES.MemberExpression ? unwrap(callee.object) : callee;
    const binding = object.type === AST_NODE_TYPES.Identifier ? importedBinding(object, this.facts.sourceCode) : null;
    return binding !== null && /^(?:node:)?querystring$/u.test(binding.module);
  }

  /** `/x=(.*)/.exec(text)` holds the text. `db.exec(sql)` does not. */
  private executed(read: Read, node: CallNode, argument: Argument | undefined): void {
    const callee = unwrap(node.callee);
    let object = callee.type === AST_NODE_TYPES.MemberExpression ? unwrap(callee.object) : callee;
    const variable = object.type === AST_NODE_TYPES.Identifier ? this.facts.variable(object) : null;
    if (variable !== null) {
      object = unwrap(this.facts.wholeStores(variable)[0]?.value ?? object);
    }
    const isRegex =
      (object.type === AST_NODE_TYPES.Literal && 'regex' in object) ||
      ((object.type === AST_NODE_TYPES.NewExpression || object.type === AST_NODE_TYPES.CallExpression) &&
        calledName(unwrap(object.callee))?.method === 'RegExp');
    if (read.text && isRegex) {
      this.passText(read, argument?.value);
    }
  }

  /** Follows a function that reads the body of the request it is given: it matters whether an argument is the request. */
  private readBody(read: Read, method: string, args: readonly TSESTree.Node[]): void {
    // A form parser builds the list of files itself, and each file.
    const isFile = !read.text && /form/iu.test(method) && read.want.slice(0, 2).some((key) => key === 'file' || key === 'files');
    if (read.want[0] !== WHOLE_REQUEST && !isFile && (BODY_READER.test(method) || (read.text && RAW_BODY_READER.test(method)))) {
      args.forEach((argument) => this.follow(argument, [WHOLE_REQUEST], false, read.frame));
    }
  }

  /** Follows `Object.fromEntries(list)`: the names decide whether it has a count of its own, the values every other part. */
  private entriesObject(read: Read, argument: Argument | undefined): void {
    const { want, text } = read;
    if (text) {
      this.passText(read, argument?.value);
    } else if (want.length === 1 && want[0] !== WHOLE_REQUEST) {
      this.follow(argument?.value, [null, '0'], true, read.frame);
    } else if (want.length > 1) {
      this.pass(read, argument?.value, [null, '1', ...want.slice(want[0] === ANY_KEYS ? 0 : 1)]);
    }
  }

  /**
   * The frame of a call entered from `up`. Null for a recursion, and when the
   * call was already entered from enough other places: functions that call each
   * other would otherwise be walked once per path between them.
   */
  private frame(up: Frame | null, call: TSESTree.Node, { fn, args }: Target, limit: number): Frame | null {
    for (let frame = up; frame !== null; frame = frame.up) {
      if (frame.call === call && frame.fn === fn) {
        return null;
      }
    }
    const entries = cached(this.entered, call, () => []);
    const own = entries.filter((frame) => frame.fn === fn);
    const known = own.find((frame) => frame.up === up);
    if (known !== undefined || own.length >= limit) {
      return known ?? null;
    }
    this.frames += 1;
    const frame = { id: this.frames, call, fn, args, up };
    entries.push(frame);
    return frame;
  }

  /** Follows what a function of this file returns. A call already entered adds nothing: it is a recursion. */
  private enter(read: Read, call: TSESTree.CallExpression, target: Target): void {
    const entered = this.frame(read.frame, call, target, MAX_ENTRIES);
    if (entered === null) {
      return;
    }
    const { fn } = target;
    if (!fn.generator) {
      this.facts.returnsOf(fn).forEach((value) => this.follow(value, read.want, read.text, entered));
      return;
    }
    for (const { argument, delegate } of this.facts.yieldsOf(fn)) {
      this.follow(argument, delegate ? read.want : insideElement(read.want), read.text, entered);
    }
  }

  /** Follows a parser's argument: the text decides everything about the object. */
  private parsed(read: Read, argument: Argument | undefined): void {
    if (read.want[0] === ENTRY_NAME || read.want[0] === WHOLE_REQUEST) {
      return;
    }
    const source = argument === undefined ? null : unwrap(argument.value);
    const inner = source?.type === AST_NODE_TYPES.CallExpression ? calledName(unwrap(source.callee)) : null;
    if (source?.type === AST_NODE_TYPES.CallExpression && inner?.root === 'JSON' && inner.method === 'stringify') {
      // `JSON.parse(JSON.stringify(x))` is a copy of `x`.
      this.passArgument(read, directCall(source).args[0]);
      return;
    }
    this.passText(read, argument?.value);
  }

  /** Follows the result of a method known by name. False when the method is not one of them. */
  private method(
    read: Read,
    object: TSESTree.Node,
    root: string | null,
    method: string,
    args: readonly Argument[],
  ): boolean {
    const { want } = read;
    const [first] = args;
    if (root === 'Object' && (method === 'keys' || method === 'values' || method === 'entries')) {
      this.objectList(read, method, first);
      return true;
    }
    if (root === 'Array' && method === 'from') {
      if (args[1] === undefined) {
        this.passArgument(read, first, anyElement(want));
      } else if (!this.results(read, args[1].value, insideElement(want))) {
        this.unshown(read, args[1].value, first?.value, anyElement(want));
      }
      return true;
    }
    if (root === 'Array' && method === 'of') {
      args.forEach((argument) => this.passArgument(read, argument, insideElement(want)));
      return true;
    }
    if (root === 'Promise') {
      const settled = method === 'allSettled' && want[1] === 'value' ? [want[0] as Key, ...want.slice(2)] : want;
      this.passArgument(read, first, method === 'race' || method === 'any' ? fromList(want) : settled);
      return true;
    }
    if (LIST_METHODS.has(method)) {
      this.listResult(read, object, method, args);
      return true;
    }
    if (ELEMENT_METHODS.has(method)) {
      if (!this.keepsLists(method, first, read, want)) {
        this.pass(read, object, fromList(want));
      }
      return true;
    }
    if (args.length === 0 && (method === 'keys' || method === 'values' || method === 'entries')) {
      this.iterated(read, object, method);
      return true;
    }
    if (args.length === 0 && method === 'next' && want[0] === 'value') {
      this.pass(read, object, [null, ...want.slice(1)]);
      return true;
    }
    if ((method === 'reduce' || method === 'reduceRight') && first !== undefined) {
      const start = args[1];
      this.passArgument(read, start);
      if (!this.results(read, first.value, want) || start === undefined) {
        this.pass(read, object, fromList(want));
      }
      return true;
    }
    if (method === 'then' || method === 'catch' || method === 'finally') {
      this.settled(read, object, method, args);
      return true;
    }
    if (method === 'valueOf' && args.length === 0) {
      this.pass(read, object);
      return true;
    }
    return false;
  }

  /** Follows what a promise settles with after `then`, `catch` or `finally`. */
  private settled(read: Read, object: TSESTree.Node, method: string, args: readonly Argument[]): void {
    const [first, second] = args;
    if (method !== 'then' || first === undefined || isNothing(unwrap(first.value))) {
      this.pass(read, object);
    } else if (!this.results(read, first.value, read.want)) {
      this.unshown(read, first.value, object, read.want);
    }
    const failed = method === 'catch' ? first : method === 'then' ? second : undefined;
    if (failed !== undefined) {
      this.results(read, failed.value, read.want);
    }
  }

  /**
   * Follows a callback the file does not show over `value`, as a call of it
   * would be: a parser, a decoder and a copy hand on the value, and what any
   * other function returns is trusted.
   */
  private unshown(read: Read, callback: TSESTree.Node, value: TSESTree.Node | undefined, want: Path | null): void {
    const called = calledName(unwrap(callback));
    const method = called?.method ?? '';
    const name = called?.root == null ? method : `${called.root}.${method}`;
    if (DATA_PARSER.test(name) || (read.text && (TEXT_FUNCTIONS.has(name) || DECODING_METHOD.test(method)))) {
      this.passText(read, value);
    } else if (COPY_FUNCTIONS.has(method)) {
      this.pass(read, value, want);
    }
  }

  /** Follows into the list `Object.keys`, `Object.values` or `Object.entries` makes of an object. */
  private objectList(read: Read, method: string, argument: Argument | undefined): void {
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

  /** Follows into `list.entries()`, `list.values()` or `list.keys()`, of a list, a form or search parameters. */
  private iterated(read: Read, object: TSESTree.Node, method: string): void {
    const { want, text } = read;
    const inside = insideElement(want);
    if (inside === null) {
      return;
    }
    const position = method === 'entries' ? inside[0] : null;
    if (text && want.length === 0) {
      this.passText(read, object);
    } else if (method === 'keys' || position === '0') {
      // The names of a form's fields are the requester's, the positions in a list are not.
      this.pass(read, text ? object : null, [ENTRY_NAME]);
    } else if (method === 'values') {
      this.pass(read, object, anyElement(want));
    } else if (position === undefined) {
      this.pass(read, text ? object : null, [null]);
      this.pass(read, text ? object : null, [ENTRY_NAME]);
    } else {
      this.pass(read, object, [null, ...inside.slice(1)]);
    }
  }

  /** True when `filter` or `find` lets only lists and strings through, and the count of one is read. */
  private keepsLists(method: string, callback: Argument | undefined, read: Read, inside: Path): boolean {
    const isPicking = method === 'filter' || method === 'find' || method === 'findLast';
    return isPicking && !read.text && inside.length === 1 && inside[0] === 'length' && callback !== undefined && isListTest(callback.value, this.facts);
  }

  /** Follows into the list an array method returns: the callback's results for `map`, the receiver's elements for the rest. */
  private listResult(read: Read, object: TSESTree.Node, method: string, args: readonly Argument[]): void {
    const inside = insideElement(read.want);
    const any = anyElement(read.want);
    // The pieces of a string are strings, whose own `length` is a number.
    if (inside === null || (method === 'split' && !read.text) || this.keepsLists(method, args[0], read, inside)) {
      return;
    }
    const callback = method === 'map' || method === 'flatMap' ? args[0]?.value : undefined;
    if (callback === undefined) {
      this.pass(read, object, any);
    } else {
      const isShown = this.results(read, callback, inside);
      if (method === 'flatMap') {
        this.results(read, callback, any);
      }
      if (!isShown) {
        this.unshown(read, callback, object, any);
      }
    }
    if (FILLING_METHODS.has(method)) {
      for (const argument of args) {
        this.passArgument(read, argument, inside);
        if (method === 'concat') {
          // An array argument is laid out, any other becomes an element.
          this.passArgument(read, argument, any);
        }
      }
    }
  }
}

/** The keys of a property path written as text (`'a.b[0]'`) or as a list of texts. */
function staticPath(node: TSESTree.Node): Path | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value.split(/[.[\]]+/u).filter((key) => key !== '');
  }
  return node.type === AST_NODE_TYPES.ArrayExpression
    ? node.elements.map((element) => (element?.type === AST_NODE_TYPES.Literal ? String(element.value) : null))
    : null;
}

/** The innermost call of `fn` the walk is in. */
function frameOf(fn: FunctionNode, from: Frame | null): Frame | null {
  let frame = from;
  while (frame !== null && frame.fn !== fn) {
    frame = frame.up;
  }
  return frame;
}

/** True when a member chain of fixed keys starts at a name or `this`, so two reads of it in one expression agree. */
function fixedChain(node: TSESTree.Node): { readonly root: TSESTree.Node; readonly keys: Path } | null {
  const keys: Key[] = [];
  let root = node;
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    const key = memberKey(root);
    if (key === null) {
      return null;
    }
    keys.push(key);
    root = unwrap(root.object);
  }
  return root.type === AST_NODE_TYPES.Identifier || root.type === AST_NODE_TYPES.ThisExpression ? { root, keys } : null;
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
  facts: CountFacts,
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
    case AST_NODE_TYPES.BinaryExpression: {
      if (inner.operator === 'instanceof') {
        const { right } = inner;
        return (
          !negated && right.type === AST_NODE_TYPES.Identifier && right.name === 'Array' && facts.isGlobal('Array', inner) && isValue(unwrap(inner.left))
        );
      }
      const isEqual = inner.operator === '===' || inner.operator === '==';
      if (!isEqual && inner.operator !== '!==' && inner.operator !== '!=') {
        return false;
      }
      if (inner.right.type === AST_NODE_TYPES.Literal && typeof inner.right.value === 'boolean') {
        // `Array.isArray(x) === false`. Only that call is known to return nothing but `true` and `false`.
        const isPlain = unwrap(inner.left).type === AST_NODE_TYPES.CallExpression;
        return isPlain && showsList(inner.left, (inner.right.value === isEqual) === negated, isValue, facts);
      }
      return (
        isEqual !== negated &&
        inner.left.type === AST_NODE_TYPES.UnaryExpression &&
        inner.left.operator === 'typeof' &&
        inner.right.type === AST_NODE_TYPES.Literal &&
        inner.right.value === 'string' &&
        isValue(unwrap(inner.left.argument))
      );
    }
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

/** `null` and `undefined`, which `then` takes for no callback. */
function isNothing(node: TSESTree.Node): boolean {
  return (node.type === AST_NODE_TYPES.Literal && node.value === null) || (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined');
}

/** True for a callback that passes only an array or a string: `Array.isArray`, `(x) => typeof x === 'string'`. */
function isListTest(callback: TSESTree.Node, facts: CountFacts): boolean {
  const fn = unwrap(callback);
  if (!isFunctionNode(fn)) {
    const called = calledName(fn);
    return called?.root === 'Array' && called.method === 'isArray' && facts.isGlobal('Array', fn);
  }
  const [param] = parametersOf(fn);
  const [test, ...others] = facts.returnsOf(fn);
  if (fn.async || fn.generator || param?.type !== AST_NODE_TYPES.Identifier || test === undefined || others.length > 0) {
    return false;
  }
  const variable = facts.variable(param);
  const isParam = (node: TSESTree.Node): boolean => node.type === AST_NODE_TYPES.Identifier && facts.variable(node) === variable;
  return variable !== null && !variable.references.some((reference) => reference.isWrite()) && showsList(test, false, isParam, facts);
}

/** Answers, for one file, whether the requester may choose a count. */
export class RequestCounts {
  private readonly facts: CountFacts;
  /** Answers per binding and path. They hold for every read of the binding: a check before one read is asked apart. */
  private readonly answers = new Map<Variable, Map<string, boolean>>();
  /** Steps the open question may still take, the questions it asks on the way included. Null when none is open. */
  private left: number | null = null;
  private readonly routes: RequestRoutes;

  constructor(
    sourceCode: SourceCode,
    /** True when a value written under the count's own name is a number, or as harmless as one. */
    private readonly isNumber: (value: TSESTree.Node) => boolean,
  ) {
    this.facts = new CountFacts(sourceCode);
    this.routes = new RequestRoutes(this.facts, (node) => this.isProvenList(node));
  }

  /**
   * True when the file shows no route at all from the request to the object,
   * not even one through a function it cannot tie to a definition. Asked for
   * `const { length } = object`, where trusting too much hides a report.
   */
  isApart(object: TSESTree.Node): boolean {
    return this.isProvenList(unwrap(object)) || !this.routes.reach(object);
  }

  /** True when the open question ran out of steps, so a refusal says nothing about the value. */
  get isSpent(): boolean {
    return this.left === 0;
  }

  /** True when `object[key]` may be a property the requester chose. */
  isChosen(object: TSESTree.Node, key: CountKey): boolean {
    const node = unwrap(object);
    const isOutermost = this.left === null;
    this.left ??= MAX_READS;
    try {
      return this.mayReach(node, key, isOutermost) && !(key === 'length' && this.isProvenList(node));
    } finally {
      if (isOutermost) {
        this.left = null;
      }
    }
  }

  private mayReach(node: TSESTree.Node, key: CountKey, isOutermost: boolean): boolean {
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
    const name = JSON.stringify(path);
    const answer = answers.get(name) ?? this.walk(node, key);
    // A question asked inside another one had only the steps that were left.
    if (!this.isSpent || isOutermost) {
      answers.set(name, answer);
    }
    return answer;
  }

  private walk(node: TSESTree.Node, key: CountKey): boolean {
    const reaches = (isProven: ((value: TSESTree.Node) => boolean) | null): boolean =>
      new CountWalk(this.facts, this.isNumber, isProven, () => this.spend()).reaches(node, key);
    // Most values never reach the request, so the checks around them are read only when one does.
    return reaches(null) && (key === 'size' || reaches((value) => this.isProvenList(value)));
  }

  private spend(): boolean {
    this.left = Math.max((this.left ?? 0) - 1, 0);
    return this.left > 0;
  }

  /**
   * True when a check shows the value to be an array or a string where it is
   * read. For a name that is never written again, a check anywhere before the
   * read. For a member of one, only the test of the `?:` or the `&&` the read
   * is a branch of: what a check further away saw may have been replaced.
   */
  private isProvenList(node: TSESTree.Node): boolean {
    const chain = fixedChain(node);
    if (chain === null || !this.isSteady(chain.root)) {
      return false;
    }
    const isSame = (candidate: TSESTree.Node): boolean => {
      const other = fixedChain(candidate);
      return (
        other !== null &&
        other.root.type === chain.root.type &&
        (chain.root.type === AST_NODE_TYPES.ThisExpression ||
          this.facts.variable(other.root as TSESTree.Identifier) === this.facts.variable(chain.root as TSESTree.Identifier)) &&
        JSON.stringify(other.keys) === JSON.stringify(chain.keys)
      );
    };
    if (
      chain.keys.length === 0 &&
      isGuardedBefore(node, (test, negated) => showsList(test, negated, isSame, this.facts), this.facts.sourceCode)
    ) {
      return true;
    }
    // `Array.isArray(x.a) ? x.a : []`, `Array.isArray(x.a) ? x.a.length : 0`.
    let branch = outermost(node);
    if (branch.parent?.type === AST_NODE_TYPES.MemberExpression && memberKey(branch.parent) === 'length') {
      branch = outermost(branch.parent);
    }
    const choice = branch.parent;
    const test = choice?.type === AST_NODE_TYPES.LogicalExpression ? choice.left : choice?.type === AST_NODE_TYPES.ConditionalExpression ? choice.test : null;
    if (test === null || (chain.keys.length > 0 && this.mayReplace(test, chain.root, isSame))) {
      return false;
    }
    if (choice?.type === AST_NODE_TYPES.LogicalExpression) {
      return choice.operator === '&&' && choice.right === branch && showsList(choice.left, false, isSame, this.facts);
    }
    return (
      choice?.type === AST_NODE_TYPES.ConditionalExpression &&
      choice.test !== branch &&
      showsList(choice.test, choice.alternate === branch, isSame, this.facts)
    );
  }

  /**
   * True when a member may differ between a test and the read after it: the
   * test assigns something, hands the object on, or runs code of this file.
   */
  private mayReplace(test: TSESTree.Node, root: TSESTree.Node, isChecked: (node: TSESTree.Node) => boolean): boolean {
    let found = this.hasGetter(root);
    const isRoot = (node: TSESTree.Node): boolean =>
      node.type === root.type && (node.type !== AST_NODE_TYPES.Identifier || node.name === (root as TSESTree.Identifier).name);
    forEachDescendant(test, this.facts.sourceCode.visitorKeys, (node) => {
      found ||=
        node.type === AST_NODE_TYPES.AssignmentExpression ||
        node.type === AST_NODE_TYPES.NewExpression ||
        node.type === AST_NODE_TYPES.TaggedTemplateExpression ||
        (node.type === AST_NODE_TYPES.UnaryExpression && node.operator === 'delete') ||
        (node.type === AST_NODE_TYPES.CallExpression &&
          (node.arguments.some((argument) => isRoot(unwrap(argument))) || this.runsFile(unwrap(node.callee), isRoot, isChecked)));
    });
    return found;
  }

  /** True when a callee may be a function of this file, or a method of the object itself and not of the checked member. */
  private runsFile(callee: TSESTree.Node, isRoot: (node: TSESTree.Node) => boolean, isChecked: (node: TSESTree.Node) => boolean): boolean {
    if (this.facts.functionsOf(callee).found.length > 0) {
      return true;
    }
    if (callee.type !== AST_NODE_TYPES.MemberExpression || isChecked(unwrap(callee.object))) {
      return false;
    }
    const chain = fixedChain(callee);
    return chain === null || isRoot(chain.root);
  }

  /** True when reading a member of the object may run a getter of this file, which may give another value the second time. */
  private hasGetter(root: TSESTree.Node): boolean {
    const variable = root.type === AST_NODE_TYPES.Identifier ? this.facts.variable(root) : null;
    const values = variable === null ? [ownerOfThis(root)] : this.facts.wholeStores(variable).map(({ value }) => unwrap(value));
    return values.some((value) => {
      switch (value?.type) {
        case AST_NODE_TYPES.ObjectExpression:
          return value.properties.some((property) => property.type === AST_NODE_TYPES.Property && property.kind === 'get');
        case AST_NODE_TYPES.ClassDeclaration:
        case AST_NODE_TYPES.ClassExpression:
          return value.body.body.some((member) => member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'get');
        case AST_NODE_TYPES.NewExpression: {
          const callee = unwrap(value.callee);
          const made = callee.type === AST_NODE_TYPES.Identifier ? this.facts.variable(callee) : null;
          return made?.defs.some((def) => def.type === 'ClassName' || def.type === 'Variable') === true;
        }
        default:
          return false;
      }
    });
  }

  /** True for `this` and for a name that keeps its first value: a `const`, or a `let` or parameter nothing writes. */
  private isSteady(root: TSESTree.Node): boolean {
    if (root.type !== AST_NODE_TYPES.Identifier) {
      return true;
    }
    const variable = this.facts.variable(root);
    const def = variable?.defs[0];
    if (variable === null || variable.defs.length !== 1 || def === undefined || withMayShadow(root, variable)) {
      return false;
    }
    if (def.type === 'Variable' && def.parent.kind === 'const') {
      return true;
    }
    const isParameter = def.type === 'Parameter';
    return (
      (isParameter || (def.type === 'Variable' && def.parent.kind === 'let')) &&
      variable.references.every((reference) => !reference.isWrite() || (reference.init === true && !isParameter)) &&
      !evalReaches(variable) &&
      !isReachableElsewhere(variable) &&
      // `arguments[0] = x` writes the parameter in a sloppy function.
      !(isParameter && (variable.scope.set.get('arguments')?.references.length ?? 0) > 0)
    );
  }
}
