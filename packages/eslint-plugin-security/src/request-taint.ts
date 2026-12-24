import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import {
  type GuardContext,
  isAllowlistedMember,
  isDotSegmentRefused,
  isLiteralTableRead,
  isProvenSafeValue,
} from './guards';
import { peel } from './raw-values';
import { shadowingWiths, squash, withMayShadow } from './utils';
import { ELEMENT_CALLBACKS, flowStep, handlerRole, peelTypeWrappers } from './value-flow';

/*
 * In-function data flow from request-shaped input to a sink, without type
 * information. A value carries the request when it is, or is built from, a
 * member of a request object (`req.query.file`, `req.body?.name`):
 *
 *  - through `const` and `let` bindings (every write is followed), destructuring
 *    and `for...of` over a carrying value;
 *  - through string building (`+`, templates), `?:`, `||` / `??`;
 *  - through member access (`parts[0]`, `JSON.parse(x).value`) and object or
 *    array literals holding it, getters included;
 *  - through calls: a call with a carrying argument, receiver or callee carries
 *    it (`trim(x)`, `x.split(',')`, `readInput()` when `readInput` was built
 *    from it), unless the callee is a known sanitizer for the sink;
 *  - through `arr.push(x)` into `arr`.
 *
 * A bare request object (`const { query } = req`) carries it too, and so does
 * a field destructured from the first parameter of a function under a request
 * field name (`({ query }) => ...`, `({ params: { file } }) => ...`).
 *
 * At each binding the sink's guard is asked first (`../guards`): a value
 * checked against an allowlist or a safe anchored regex before the sink stops
 * the flow there.
 *
 * A proof holds only for the text that was checked. Below a call that is not
 * known to keep its arguments' text (a decoder such as `decodeURIComponent`,
 * a string method such as `replace` or `slice`, `path.parse(x).name`,
 * `basename(x, ext)`, `new URL(x)`, a helper), and below a member read of a
 * checked value, regex and schema proofs, sanitizers and dot checks no longer
 * cut the flow: `%2e%2e` passes a check for `..` and decodes to it, and
 * `'...'` passes a dot check while `path.parse('...').name` is `..`.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;

const MAX_DEPTH = 24;

/** Calls whose result carries none of the input's characters that matter. */
const NUMERIC_CALLS: ReadonlySet<string> = new Set(['Number', 'parseInt', 'parseFloat', 'Boolean']);
/** Properties whose value is not the input's text. */
const NON_TEXT_PROPERTIES: ReadonlySet<string> = new Set(['length', 'size']);
/** Methods that put a value into the array they are called on. */
const ARRAY_WRITERS: ReadonlySet<string> = new Set(['push', 'unshift', 'splice', 'fill']);
/**
 * Functions that decode text into characters a check on the input never saw.
 * URL parsing reads `%2e%2e` as a `..` segment, and `fileURLToPath`
 * percent-decodes the path, so `new URL(\`./${n}/\`, base)` climbs for an `n` that
 * passed a dot check.
 */
const DECODERS: ReadonlySet<string> = new Set([
  'decodeURIComponent',
  'decodeURI',
  'unescape',
  'atob',
  'fileURLToPath',
  'URL',
]);
/**
 * Methods whose result keeps a checked value checked: case changes, a string
 * conversion and joining checked parts. Any other method on a checked value
 * (`replace`, `slice`, `trim`, `normalize`, `split`) can make `..` or a
 * separator out of text that had none.
 */
const PRESERVING_METHODS: ReadonlySet<string> = new Set([
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
  'toString',
  'valueOf',
  'join',
  'concat',
]);
/** Array methods whose callback takes two values of the array (`reduce` also the value before). */
const PAIR_CALLBACKS: ReadonlySet<string> = new Set(['reduce', 'reduceRight', 'sort', 'toSorted']);
/** Fields of a request object that hold the requester's input. */
const REQUEST_FIELDS: ReadonlySet<string> = new Set([
  'query',
  'params',
  'body',
  'headers',
  'cookies',
  'files',
  'file',
  'request',
]);

export interface TaintOptions {
  /** Root identifiers of request-shaped input (`req`, `request`, `ctx`). */
  readonly requestObjects: ReadonlySet<string>;
  /** Where the value is used: decides which guards and sanitizers count. */
  readonly context: GuardContext;
  /** Callee source texts whose result is safe for the sink (`path.extname`). */
  readonly sanitizers: ReadonlySet<string>;
  /**
   * Callee source texts whose result is one path segment with no separator,
   * which may still be `.` or `..` (`path.basename`): it is safe only when the
   * binding that holds it is refused as `..` before the sink.
   */
  readonly segmentSanitizers?: ReadonlySet<string>;
  /**
   * Callee source texts whose result keeps each argument's text (`path.join`,
   * `path.resolve`, `path.normalize`), so a proof on an argument carries over.
   * Any other call reshapes the value and its arguments' proofs no longer hold.
   */
  readonly preservingCalls?: ReadonlySet<string>;
  /**
   * Also require a segment sanitizer's result to be refused as empty, for a
   * sink that acts on a directory (`basename('/')` is `''`, and
   * `join(base, '')` is the base itself).
   */
  readonly refuseEmptySegment?: boolean;
  /**
   * True for a read the caller proves safe at the sink (a resolved path whose
   * containment test decides whether the sink runs): the flow stops there
   * only when the value read reaches the sink as it is, through bindings,
   * holders and identity helpers. A join, a `+`, a template or any other call
   * between them builds a new path, which the test says nothing about.
   */
  readonly contained?: (node: TSESTree.Identifier) => boolean;
  /** Bindings that are themselves the input followed (a helper's parameter). */
  readonly sourceVariables?: Pick<ReadonlySet<Variable>, 'has'>;
  /** Decides alone which reads name a request object, in place of `requestObjects`, `handlerRequests` and `handlerResponses`. */
  readonly readsRequest?: (node: TSESTree.Identifier) => boolean;
  /**
   * Also take a handler's request parameter as request-shaped input, whatever
   * its name: the first parameter of a route handler, a Nest `@Req()` (see
   * `handlerRole` in `./value-flow`).
   */
  readonly handlerRequests?: boolean;
  /**
   * Also take a handler's response parameter as input, whatever its name
   * (`res.locals` holds what earlier middleware put there).
   */
  readonly handlerResponses?: boolean;
  /**
   * Also follow a callback's element parameter back to the array the callback
   * is handed to: `n` in `names.forEach((n) => ...)`, `xs.map(...)`,
   * `xs.filter(...)`, both parameters of a `sort` comparator, the
   * accumulator and the element of `reduce`, the parameter that receives
   * the array itself, a rest parameter over those, and the value of
   * `promise.then((v) => ...)`. An element of an array literal
   * is the element as it is (`[a, b].forEach((v) => ...)`); an element of
   * anything else carries what that value carries, like the binding of
   * `for (const v of xs)`.
   */
  readonly elementCallbacks?: boolean;
}

interface Walk {
  readonly options: TaintOptions;
  readonly sink: TSESTree.Node;
  readonly sourceCode: SourceCode;
  readonly seen: Set<Variable>;
  /**
   * For each `with` statement whose object was already followed, or is being
   * followed, in this walk: the shallowest depth it was followed from, by the
   * walk flags (see `withFlags`) it was followed under. Shared by every copy
   * of the walk, so nested `with` statements are followed once per depth
   * they are first reached shallower at, not once per path through them.
   */
  readonly withsFollowed: Map<TSESTree.WithStatement, number[]>;
  /** True below a decoder or a reshaping method: proofs on the text no longer hold. */
  readonly reshaped: boolean;
  /** True once a step built new text around the value or took part of it: the sink gets another value. */
  readonly rebuilt: boolean;
}

/**
 * The request member a value, or one of several, carries at `sink`
 * (`req.query.file`), or null when none reaches it.
 */
export function requestSourceOf(
  node: TSESTree.Node | readonly TSESTree.Node[],
  sink: TSESTree.Node,
  options: TaintOptions,
  sourceCode: SourceCode,
): TSESTree.Node | null {
  // With `readsRequest` a variable is followed once, not once per path: names written from each other have countless paths.
  const seen = options.readsRequest === undefined ? new Set<Variable>() : Object.assign(new Set<Variable>(), { delete: () => false });
  const walk: Walk = { options, sink, sourceCode, seen, withsFollowed: new Map(), reshaped: false, rebuilt: false };
  return [node].flat().reduce<TSESTree.Node | null>((found, value) => found ?? carried(value, walk, 0), null);
}

function rootIdentifier(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = peel(node);
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    current = peel(current.object);
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

/** True when `node` names a request object: by name, or by its place in a handler. */
function isRequestObject(node: TSESTree.Identifier, walk: Walk): boolean {
  return walk.options.readsRequest?.(node) ?? (
    walk.options.requestObjects.has(node.name) ||
    (walk.options.handlerRequests === true && handlerRole(node, walk.sourceCode) === 'request') ||
    (walk.options.handlerResponses === true && handlerRole(node, walk.sourceCode) === 'response')
  );
}

function isRequestMember(node: TSESTree.Node, walk: Walk): boolean {
  const inner = node.type === AST_NODE_TYPES.ChainExpression ? node.expression : node;
  if (inner.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const root = rootIdentifier(inner);
  return root !== null && isRequestObject(root, walk);
}

function carried(raw: TSESTree.Node, walk: Walk, depth: number): TSESTree.Node | null {
  if (depth > MAX_DEPTH) {
    return null;
  }
  const next = (child: TSESTree.Node | null | undefined): TSESTree.Node | null =>
    child == null ? null : carried(child, walk, depth + 1);
  const rebuiltWalk = walk.rebuilt ? walk : { ...walk, rebuilt: true };
  const built = (child: TSESTree.Node | null | undefined): TSESTree.Node | null =>
    child == null ? null : carried(child, rebuiltWalk, depth + 1);
  const firstOf = (
    children: readonly (TSESTree.Node | null)[],
    step: (child: TSESTree.Node | null) => TSESTree.Node | null = next,
  ): TSESTree.Node | null => {
    for (const child of children) {
      const found = step(child);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };

  if (isRequestMember(raw, walk)) {
    // `if (!NAMES.includes(req.params.name)) return` leaves an author's literal.
    return isAllowlistedMember(raw, walk.sink, walk.sourceCode) ? null : raw;
  }
  // A value proven harmless (a confined schema's output, a literal table read)
  // cuts the flow wherever it sits, not only behind a binding. A literal
  // table read stays an author's literal even when decoded.
  if (
    raw.type !== AST_NODE_TYPES.Identifier &&
    (isLiteralTableRead(raw, walk.sourceCode) ||
      (!walk.reshaped &&
        isProvenSafeValue(raw, walk.sink, walk.options.context, walk.sourceCode)))
  ) {
    return null;
  }
  const node = raw;
  // An exact move keeps the text: `forward(x)`, `holder.value`, `items[0]`
  // and `await Promise.resolve(x)` are `x`. A move a proof may rely on
  // replaces the expression, so the proofs of `x` hold. A looser move only
  // adds what it carries to what the expression carries by its own shape.
  // A configured sanitizer keeps its meaning even when this file defines it.
  if (
    (node.type === AST_NODE_TYPES.CallExpression &&
      !walk.options.sanitizers.has(squash(walk.sourceCode.getText(peelTypeWrappers(node.callee))))) ||
    node.type === AST_NODE_TYPES.MemberExpression ||
    node.type === AST_NODE_TYPES.AwaitExpression
  ) {
    const exact = flowStep(node, walk.sink, walk.sourceCode);
    if (exact !== null) {
      return next(exact.node);
    }
    const loose = flowStep(node, walk.sink, walk.sourceCode, 'taint');
    const moved = loose === null ? null : built(loose.node);
    if (moved !== null) {
      return moved;
    }
  }
  switch (node.type) {
    case AST_NODE_TYPES.Identifier:
      return carriedByVariable(node, walk, depth);
    case AST_NODE_TYPES.ChainExpression:
      return next(node.expression);
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
      return next(node.expression);
    case AST_NODE_TYPES.AwaitExpression:
      return next(node.argument);
    case AST_NODE_TYPES.TemplateLiteral:
      return firstOf(node.expressions, built);
    case AST_NODE_TYPES.TaggedTemplateExpression:
      return firstOf(node.quasi.expressions, built);
    case AST_NODE_TYPES.BinaryExpression:
      // Only `+` builds a string; comparisons and arithmetic yield booleans and numbers.
      return node.operator === '+' ? firstOf([node.left, node.right], built) : null;
    case AST_NODE_TYPES.LogicalExpression:
      return firstOf([node.left, node.right]);
    case AST_NODE_TYPES.ConditionalExpression:
      return firstOf([node.consequent, node.alternate]);
    case AST_NODE_TYPES.SequenceExpression:
      return next(node.expressions.at(-1));
    case AST_NODE_TYPES.AssignmentExpression:
      return node.operator === '=' ? next(node.right) : built(node.right);
    case AST_NODE_TYPES.MemberExpression:
      if (
        !node.computed &&
        node.property.type === AST_NODE_TYPES.Identifier &&
        NON_TEXT_PROPERTIES.has(node.property.name)
      ) {
        return null;
      }
      // A part of a checked value is not the checked text (`n[0]`, `parse(n).name`).
      return carried(node.object, { ...rebuiltWalk, reshaped: true }, depth + 1);
    case AST_NODE_TYPES.ArrayExpression:
      return firstOf(
        node.elements.map((element) => element ?? null),
        built,
      );
    case AST_NODE_TYPES.SpreadElement:
      return built(node.argument);
    case AST_NODE_TYPES.ObjectExpression:
      return firstOf(
        node.properties.map((property) => property),
        built,
      );
    case AST_NODE_TYPES.Property:
      if (
        node.value.type === AST_NODE_TYPES.FunctionExpression ||
        node.value.type === AST_NODE_TYPES.ArrowFunctionExpression
      ) {
        return carriedByReturn(node.value, rebuiltWalk, depth);
      }
      return built(node.value);
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
      return carriedByReturn(node, rebuiltWalk, depth);
    case AST_NODE_TYPES.CallExpression:
    case AST_NODE_TYPES.NewExpression:
      return carriedByCall(node, walk, depth);
    default:
      return null;
  }
}

/** A function value carries the request when it returns a carrying value (a closure over it). */
function carriedByReturn(
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  walk: Walk,
  depth: number,
): TSESTree.Node | null {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return carried(fn.body, walk, depth + 1);
  }
  for (const statement of fn.body.body) {
    if (statement.type === AST_NODE_TYPES.ReturnStatement && statement.argument !== null) {
      const found = carried(statement.argument, walk, depth + 1);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/**
 * True for a call that decodes its argument into new characters:
 * `decodeURIComponent(x)`, `querystring.unescape(x)`, `String.fromCharCode(...)`,
 * or `Buffer.from(x, enc)` with an encoding other than utf8 (base64, hex).
 */
function isDecoder(node: TSESTree.CallExpression | TSESTree.NewExpression): boolean {
  const callee = peelTypeWrappers(node.callee);
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return DECODERS.has(callee.name);
  }
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.computed ||
    callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const method = callee.property.name;
  const owner = callee.object.type === AST_NODE_TYPES.Identifier ? callee.object.name : null;
  if (
    method === 'unescape' ||
    method === 'fromCharCode' ||
    method === 'fromCodePoint' ||
    method === 'fileURLToPath' ||
    method === 'URL'
  ) {
    return true;
  }
  if (owner === 'Buffer' && method === 'from') {
    const encoding = node.arguments[1];
    return !(
      encoding === undefined ||
      (encoding.type === AST_NODE_TYPES.Literal &&
        typeof encoding.value === 'string' &&
        /^utf-?8$/iu.test(encoding.value))
    );
  }
  return false;
}

/** Global calls that keep their argument's text: a string conversion and URI encoding. */
const TEXT_KEEPING_GLOBALS: ReadonlySet<string> = new Set(['String', 'encodeURIComponent', 'encodeURI']);

/**
 * True when a call's result keeps each argument's text, so a proof on an
 * argument still holds for it: a call in `preservingCalls` (`path.join`),
 * a segment sanitizer with one argument (`basename(x)`, not `basename(x, ext)`),
 * the global `String(x)` and URI encoding, or a text-keeping method of a
 * literal (`'a'.concat(b)`, `['a', b].join(sep)`). A method on any other
 * receiver (`qs.join(n)`, `lib.concat(n)`, `x.toString(n)`) is not known to
 * be the string or array one. Every other call, `path.parse`, `_.trim`,
 * `new URL`, a local `String` and local helpers included, may change the text.
 */
function keepsArgumentText(
  node: TSESTree.CallExpression | TSESTree.NewExpression,
  callee: TSESTree.Node,
  calleeText: string,
  walk: Walk,
): boolean {
  if (node.type === AST_NODE_TYPES.NewExpression) {
    return false;
  }
  if (walk.options.preservingCalls?.has(calleeText) === true) {
    return true;
  }
  if (walk.options.segmentSanitizers?.has(calleeText) === true) {
    return node.arguments.length === 1;
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const variable = findVariable(walk.sourceCode.getScope(callee), callee);
    if (variable === null || variable.defs.length === 0) {
      return TEXT_KEEPING_GLOBALS.has(callee.name);
    }
    return returnsItsParameter(variable);
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !reshapesReceiver(callee) &&
    isLiteralReceiver(callee.object)
  );
}

/** True for a call to a local function that only returns one of its parameters (`forward(x)`). */
function isIdentityCall(
  node: TSESTree.CallExpression | TSESTree.NewExpression,
  callee: TSESTree.Node,
  walk: Walk,
): boolean {
  if (node.type !== AST_NODE_TYPES.CallExpression || callee.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = findVariable(walk.sourceCode.getScope(callee), callee);
  return variable !== null && variable.defs.length > 0 && returnsItsParameter(variable);
}

/**
 * True for a local function that returns one of its parameters as it is on
 * every return (`function forward(v) { return v; }`), a parameter nothing in
 * it writes: every parameter is a plain name (a default value may write
 * another one), and nothing assigns the function's binding again.
 */
function returnsItsParameter(variable: Variable): boolean {
  const def = variable.defs[0];
  if (
    variable.defs.length !== 1 ||
    def === undefined ||
    variable.references.some((reference) => reference.isWrite() && reference.init !== true)
  ) {
    return false;
  }
  let fn: TSESTree.Node | null = null;
  if (def.type === 'FunctionName') {
    fn = def.node;
  } else if (
    def.type === 'Variable' &&
    def.parent.kind === 'const' &&
    def.node.init != null
  ) {
    fn = peelTypeWrappers(def.node.init);
  }
  if (
    fn === null ||
    (fn.type !== AST_NODE_TYPES.FunctionDeclaration &&
      fn.type !== AST_NODE_TYPES.FunctionExpression &&
      fn.type !== AST_NODE_TYPES.ArrowFunctionExpression) ||
    fn.async ||
    fn.generator ||
    fn.params.some((param) => param.type !== AST_NODE_TYPES.Identifier)
  ) {
    return false;
  }
  const parameters = new Set(
    fn.params.flatMap((param) => (param.type === AST_NODE_TYPES.Identifier ? [param.name] : [])),
  );
  const isParameter = (node: TSESTree.Node | null): boolean => {
    const inner = node === null ? null : peelTypeWrappers(node);
    return inner?.type === AST_NODE_TYPES.Identifier && parameters.has(inner.name);
  };
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return isParameter(fn.body);
  }
  // Only a body of plain returns: anything else may write the parameter first.
  return (
    fn.body.body.length > 0 &&
    fn.body.body.every(
      (statement) => statement.type === AST_NODE_TYPES.ReturnStatement && isParameter(statement.argument),
    )
  );
}

/** A string, template or array literal: its `concat` and `join` are the built-in ones. */
function isLiteralReceiver(node: TSESTree.Node): boolean {
  const inner = peelTypeWrappers(node);
  return (
    (inner.type === AST_NODE_TYPES.Literal && typeof inner.value === 'string') ||
    inner.type === AST_NODE_TYPES.TemplateLiteral ||
    inner.type === AST_NODE_TYPES.ArrayExpression
  );
}

/**
 * True for a method call on a value that can reshape its text (`x.replace(...)`,
 * `x.slice(1)`, `x.normalize('NFKC')`), as opposed to one that keeps it checked.
 */
function reshapesReceiver(callee: TSESTree.MemberExpression): boolean {
  return (
    callee.computed ||
    callee.property.type !== AST_NODE_TYPES.Identifier ||
    !PRESERVING_METHODS.has(callee.property.name)
  );
}

function carriedByCall(
  node: TSESTree.CallExpression | TSESTree.NewExpression,
  walk: Walk,
  depth: number,
): TSESTree.Node | null {
  const callee = peelTypeWrappers(node.callee);
  const calleeText = squash(walk.sourceCode.getText(callee));
  if (!walk.reshaped && walk.options.sanitizers.has(calleeText)) {
    return null;
  }
  if (callee.type === AST_NODE_TYPES.Identifier && NUMERIC_CALLS.has(callee.name)) {
    return null;
  }
  // Only a call known to keep its arguments' text keeps their proofs:
  // `basename('...', extname('...'))` and `path.parse('...').name` are `..`.
  const reshapedWalk =
    !walk.reshaped && (isDecoder(node) || !keepsArgumentText(node, callee, calleeText, walk))
      ? { ...walk, reshaped: true }
      : walk;
  // Only an identity helper hands an argument on as it is: `join`, `String` and the rest build a new value.
  const argumentWalk =
    reshapedWalk.rebuilt || isIdentityCall(node, callee, walk) ? reshapedWalk : { ...reshapedWalk, rebuilt: true };
  for (const arg of node.arguments) {
    const found = carried(arg, argumentWalk, depth + 1);
    if (found !== null) {
      return found;
    }
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const receiverWalk =
      !walk.reshaped && reshapesReceiver(callee)
        ? { ...walk, reshaped: true, rebuilt: true }
        : { ...walk, rebuilt: true };
    return carried(callee.object, receiverWalk, depth + 1);
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const variable = findVariable(walk.sourceCode.getScope(callee), callee);
    const def = variable?.defs[0];
    // A local function value built from the request: `const read = capture(input); read()`.
    if (def?.type === 'Variable') {
      return carried(callee, walk.rebuilt ? walk : { ...walk, rebuilt: true }, depth + 1);
    }
  }
  return null;
}

/** The walk flags a `with` object's result depends on, as one bit each. */
function withFlags(walk: Walk): number {
  return (walk.reshaped ? 1 : 0) | (walk.rebuilt ? 2 : 0);
}

/**
 * The request source the object of a `with` carries, for a read of `node`
 * that object may stand in for (see `shadowingWiths`), else null. Each `with`
 * is followed again only from a shallower depth than before, per set of walk
 * flags: its object is often a name that outer `with` objects may hide in
 * turn, and following those again for every inner `with` grows exponentially
 * with the nesting. A follow cut off near `MAX_DEPTH` has less room than one
 * from higher up, so a shallower read still follows it.
 */
function withObjectSource(
  node: TSESTree.Identifier,
  variable: Variable | null,
  walk: Walk,
  depth: number,
): TSESTree.Node | null {
  const flags = withFlags(walk);
  for (const statement of shadowingWiths(node, variable)) {
    const followed = walk.withsFollowed.get(statement) ?? [];
    if ((followed[flags] ?? Number.POSITIVE_INFINITY) <= depth) {
      continue;
    }
    followed[flags] = depth;
    walk.withsFollowed.set(statement, followed);
    const found = carried(statement.object, walk, depth + 1);
    if (found !== null) {
      // A caller may drop a source and go on, so a found one is followed again when asked.
      followed[flags] = Number.POSITIVE_INFINITY;
      return found;
    }
  }
  return null;
}

/**
 * A value a binding may take after its declaration, in reference order:
 * `write` is the right side of a declaration or assignment, `element` is
 * written into the array the binding holds (`arr.push(x)`, `arr[i] = x`).
 */
interface VariableWrite {
  readonly node: TSESTree.Node;
  readonly kind: 'write' | 'element';
}

interface VariableWrites {
  /** True when the binding is assigned after its declaration. */
  readonly rebuilt: boolean;
  readonly entries: readonly VariableWrite[];
}

/** A variable with more writes than this is not followed to a URL: every sink that reads it would walk them all again. */
export const MAX_WRITES = 100;
const VARIABLE_WRITES_CACHE = new WeakMap<Variable, VariableWrites>();

/** The writes of a binding (see `VariableWrite`), scanned once per binding. */
export function variableWrites(variable: Variable): VariableWrites {
  const cached = VARIABLE_WRITES_CACHE.get(variable);
  if (cached !== undefined) {
    return cached;
  }
  let rebuilt = false;
  const entries: VariableWrite[] = [];
  for (const reference of variable.references) {
    if (reference.isWrite()) {
      if (reference.init !== true) {
        rebuilt = true;
      }
      if (reference.writeExpr != null) {
        entries.push({ node: reference.writeExpr, kind: 'write' });
        continue;
      }
    }
    const parent = reference.identifier.parent;
    if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== reference.identifier) {
      continue;
    }
    const grand = parent.parent;
    if (
      grand?.type === AST_NODE_TYPES.CallExpression &&
      grand.callee === parent &&
      !parent.computed &&
      parent.property.type === AST_NODE_TYPES.Identifier &&
      ARRAY_WRITERS.has(parent.property.name)
    ) {
      for (const arg of grand.arguments) {
        entries.push({ node: arg, kind: 'element' });
      }
    } else if (grand?.type === AST_NODE_TYPES.AssignmentExpression && grand.left === parent) {
      entries.push({ node: grand.right, kind: 'element' });
    }
  }
  const result: VariableWrites = { rebuilt, entries };
  VARIABLE_WRITES_CACHE.set(variable, result);
  return result;
}

function carriedByVariable(
  node: TSESTree.Identifier,
  walk: Walk,
  depth: number,
): TSESTree.Node | null {
  if (isRequestObject(node, walk)) {
    // The request object itself, reached through `const { query } = req`.
    return node;
  }
  const variable = findVariable(walk.sourceCode.getScope(node), node);
  if (variable !== null && walk.seen.has(variable)) {
    return null;
  }
  // A `with` object may stand in for the binding: it may carry the request
  // itself, and nothing proven about the binding holds for the read.
  const fromWith = withObjectSource(node, variable, walk, depth);
  if (fromWith !== null) {
    return fromWith;
  }
  if (
    variable !== null &&
    !walk.reshaped &&
    (isProvenSafeValue(node, walk.sink, walk.options.context, walk.sourceCode) ||
      (!walk.rebuilt && walk.options.contained?.(node) === true && !withMayShadow(node, variable)))
  ) {
    return null;
  }
  if (variable === null) {
    return null;
  }
  if (walk.options.sourceVariables?.has(variable) === true || isRequestFieldParameter(variable)) {
    return node;
  }
  // A callback's parameter holds the value it was handed, as it is: `v` in `[x].forEach((v) => ...)`
  // or `Promise.resolve(x).then((v) => ...)`.
  let received = false;
  if (variable.defs[0]?.type === 'Parameter') {
    const exact = flowStep(node, walk.sink, walk.sourceCode);
    const step = exact ?? flowStep(node, walk.sink, walk.sourceCode, 'taint');
    if (step !== null) {
      received = true;
      walk.seen.add(variable);
      let moved: TSESTree.Node | null;
      try {
        moved = carried(step.node, walk, depth + 1);
      } finally {
        walk.seen.delete(variable);
      }
      // An exact move decides; a looser one only adds a source.
      if (exact !== null || moved !== null) {
        return moved;
      }
    }
  }
  // `n` in `names.forEach((n) => ...)` is an element of `names`. A parameter
  // that received one known value above has been followed already.
  if (walk.options.elementCallbacks === true && !received) {
    const sources = elementSources(variable);
    if (sources !== null) {
      walk.seen.add(variable);
      try {
        for (const element of sources.exact) {
          const found = carried(element, walk, depth + 1);
          if (found !== null) {
            return found;
          }
        }
        // Like the value of `for (const n of names)`: what the holder carries, its elements carry.
        for (const holder of sources.parts) {
          const found = carried(holder, walk, depth + 1);
          if (found !== null) {
            return found;
          }
        }
      } finally {
        walk.seen.delete(variable);
      }
    }
  }
  // `const name = basename(x)` refused as `..` before the sink is one segment
  // that stays in its directory.
  const segmentChecked =
    !walk.reshaped &&
    (walk.options.segmentSanitizers?.size ?? 0) > 0 &&
    isDotSegmentRefused(node, walk.sink, walk.sourceCode, walk.options.refuseEmptySegment === true);
  // A binding written after its declaration (`p += '/..'`, `p = join(p, '..')`) may hold a value built from a read.
  const { rebuilt, entries } = variableWrites(variable);
  const writesWalk = !walk.rebuilt && rebuilt ? { ...walk, rebuilt: true } : walk;
  const elementWalk = walk.rebuilt ? walk : { ...walk, rebuilt: true };
  walk.seen.add(variable);
  try {
    for (const entry of walk.options.readsRequest !== undefined && entries.length > MAX_WRITES ? [] : entries) {
      if (entry.kind === 'write' && segmentChecked && isSegmentSanitizerCall(entry.node, walk)) {
        continue;
      }
      const found = carried(entry.node, entry.kind === 'write' ? writesWalk : elementWalk, depth + 1);
      if (found !== null) {
        return found;
      }
    }
    return null;
  } finally {
    walk.seen.delete(variable);
  }
}

/**
 * Where a callback's parameter takes its value from when the callback is the
 * first argument of an array method or of `then` (see `TaintOptions.elementCallbacks`):
 * `exact` holds the elements of an array literal, each handed over as it is,
 * `parts` the values the parameter takes an element of (a receiver that is not
 * a literal, an array spread into one, the start value of a `reduce`). The
 * parameter that receives the array itself (`(n, i, all) => all[i]`) and a
 * rest parameter that takes an element or the array (`(...args) => args[0]`)
 * take the receiver. Null for any other binding: the index, the second
 * handler of `then`. A value read off `arguments` is not followed.
 */
function elementSources(
  variable: Variable,
): { exact: TSESTree.Node[]; parts: TSESTree.Node[] } | null {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def?.type !== 'Parameter') {
    return null;
  }
  const fn = def.node;
  if (fn.type !== AST_NODE_TYPES.ArrowFunctionExpression && fn.type !== AST_NODE_TYPES.FunctionExpression) {
    return null;
  }
  const call = fn.parent;
  if (
    call.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== fn ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    call.callee.computed ||
    call.callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const method = call.callee.property.name;
  const pair = PAIR_CALLBACKS.has(method);
  // `p.then((v) => ...)`: the value the promise settles with is a part of what built the promise.
  if (!pair && !ELEMENT_CALLBACKS.has(method) && method !== 'then') {
    return null;
  }
  // The parameter the binding belongs to: itself, or the pattern that declares it.
  const index = fn.params.findIndex(
    (param) => param.range[0] <= def.name.range[0] && param.range[1] >= def.name.range[1],
  );
  const param = fn.params[index];
  if (param === undefined) {
    return null;
  }
  // Where the array itself is handed over: `(element, index, array)`, `(accumulator, element, index, array)`.
  const reducer = method === 'reduce' || method === 'reduceRight';
  const arrayIndex = reducer ? 3 : ELEMENT_CALLBACKS.has(method) ? 2 : -1;
  const lastElement = pair ? 1 : 0;
  if (param.type === AST_NODE_TYPES.RestElement) {
    // `(...all) => all[0]`: the rest holds every argument from its position on.
    return index <= lastElement || (arrayIndex !== -1 && index <= arrayIndex)
      ? { exact: [], parts: [peelTypeWrappers(call.callee.object), ...(reducer && call.arguments[1] !== undefined ? [fn] : [])] }
      : null;
  }
  if (index === arrayIndex) {
    return { exact: [], parts: [peelTypeWrappers(call.callee.object)] };
  }
  if (index > lastElement) {
    return null;
  }
  const receiver = peelTypeWrappers(call.callee.object);
  const exact: TSESTree.Node[] = [];
  const parts: TSESTree.Node[] = [];
  // Only a plain, never written name is the element as it is: a pattern takes a part of it.
  const plain =
    param.type === AST_NODE_TYPES.Identifier &&
    !variable.references.some((reference) => reference.isWrite() && reference.init !== true);
  if (receiver.type === AST_NODE_TYPES.ArrayExpression && plain && ELEMENT_CALLBACKS.has(method)) {
    for (const element of receiver.elements) {
      if (element === null) {
        continue;
      }
      if (element.type === AST_NODE_TYPES.SpreadElement) {
        parts.push(element.argument);
      } else {
        exact.push(element);
      }
    }
  } else {
    parts.push(receiver);
  }
  if (method === 'reduce' || method === 'reduceRight') {
    // The accumulator is the start value, an element, or what the callback returned before.
    const start = call.arguments[1];
    if (start !== undefined) {
      parts.push(start.type === AST_NODE_TYPES.SpreadElement ? start.argument : start);
    }
    parts.push(fn);
  }
  return { exact, parts };
}

/**
 * True for a call to a segment sanitizer (`basename(x)`), read through type
 * wrappers, `await` and case changes (`basename(x).toLowerCase()`).
 */
function isSegmentSanitizerCall(node: TSESTree.Node, walk: Walk): boolean {
  let current = peelTypeWrappers(node);
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (current.type === AST_NODE_TYPES.AwaitExpression) {
      current = peelTypeWrappers(current.argument);
      continue;
    }
    if (current.type !== AST_NODE_TYPES.CallExpression) {
      return false;
    }
    const callee = peelTypeWrappers(current.callee);
    if (walk.options.segmentSanitizers?.has(squash(walk.sourceCode.getText(callee))) === true) {
      return true;
    }
    if (
      callee.type !== AST_NODE_TYPES.MemberExpression ||
      callee.computed ||
      callee.property.type !== AST_NODE_TYPES.Identifier ||
      !CASE_METHODS.has(callee.property.name)
    ) {
      return false;
    }
    current = peelTypeWrappers(callee.object);
  }
  return false;
}

const CASE_METHODS: ReadonlySet<string> = new Set([
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
]);

/**
 * True for a binding destructured from the first parameter of a function under
 * a request field name: `query` in `({ query }) => ...`, `file` in
 * `({ params: { file } }) => ...`, `q` in `({ query: q }) => ...`.
 */
export function isRequestFieldParameter(variable: Variable): boolean {
  const def = variable.defs[0];
  if (def?.type !== 'Parameter') {
    return false;
  }
  const fn = def.node;
  if (
    fn.type !== AST_NODE_TYPES.FunctionDeclaration &&
    fn.type !== AST_NODE_TYPES.FunctionExpression &&
    fn.type !== AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return false;
  }
  const first = fn.params[0];
  // Climb from the bound name to the first parameter, noting the outermost key.
  let current: TSESTree.Node = def.name;
  let field: string | null = null;
  for (let depth = 0; depth < MAX_DEPTH && current !== first; depth += 1) {
    const parent: TSESTree.Node | undefined = current.parent;
    if (parent === undefined) {
      return false;
    }
    if (parent.type === AST_NODE_TYPES.Property && parent.value === current) {
      field =
        !parent.computed && parent.key.type === AST_NODE_TYPES.Identifier
          ? parent.key.name
          : parent.key.type === AST_NODE_TYPES.Literal && typeof parent.key.value === 'string'
            ? parent.key.value
            : null;
    } else if (
      parent.type !== AST_NODE_TYPES.ObjectPattern &&
      parent.type !== AST_NODE_TYPES.AssignmentPattern &&
      parent.type !== AST_NODE_TYPES.ArrayPattern
    ) {
      return false;
    }
    current = parent;
  }
  return current === first && first.type !== AST_NODE_TYPES.Identifier && field !== null && REQUEST_FIELDS.has(field);
}
