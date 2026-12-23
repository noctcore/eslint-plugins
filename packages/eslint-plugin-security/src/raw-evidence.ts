import { isFunctionNode, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { reachingValues } from './reaching-writes';
import { peelChain } from './reading-calls';
import { squash } from './utils';
import {
  flowStep,
  handlerRole,
  isConstBinding,
  isGlobal,
  isRawFieldParameter,
  isRequestPattern,
  localFunction,
  MAX_FLOW_DEPTH,
  memberKey,
  neverReassigned,
  propertyKey,
} from './value-flow';

/*
 * Positive evidence that a value is a request field as the framework parsed
 * it. A query string (`?next=/a&next=/b`), a JSON body and a parsed cookie can
 * each hold an array or an object where the code expects a string, and a type
 * annotation or a cast does not change that.
 *
 * Not evidence: a string built from the value (`String(x)`, a template), the
 * result of any other call (`req.get(name)`, `searchParams.get(name)`, a
 * schema's output), a route parameter, a header, and a parameter of a function
 * that is not known to be a request handler.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;

/** Keys from an object down to a value inside it; null for a key computed at run time. */
export type KeyPath = readonly (string | null)[];

/** A value named as a binding and the keys from what it holds down to the value. */
export interface MemberOf {
  readonly root: Variable;
  readonly path: KeyPath;
}

export interface Evidence {
  /** True when the value may be the request field itself, not a string made from it. */
  readonly raw: boolean;
  /** Every binding that holds the value on the way from the request to the read. */
  readonly names: ReadonlySet<Variable>;
  /** The places in the request object the value was read from. */
  readonly members: readonly MemberOf[];
}

const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'ctx']);
/** Members that hold a request object: `c.req`, `this.request`, `res.req`. */
const REQUEST_MEMBERS: ReadonlySet<string> = new Set(['req', 'request']);
/** Parts of a request a framework fills with parsed data. */
const PARSED_FIELDS: ReadonlySet<string> = new Set(['query', 'body', 'cookies', 'searchParams']);

/** The keys a destructuring pattern reads on the way down to `name`, outermost first. */
function patternKeys(pattern: TSESTree.Node, name: TSESTree.Node): KeyPath {
  const keys: (string | null)[] = [];
  for (let current = name; current !== pattern && current.parent !== undefined; current = current.parent) {
    const parent = current.parent;
    if (parent.type === AST_NODE_TYPES.Property) {
      keys.unshift(propertyKey(parent));
    } else if (parent.type === AST_NODE_TYPES.ArrayPattern) {
      keys.unshift(String(parent.elements.indexOf(current as TSESTree.DestructuringPattern)));
    }
  }
  return keys;
}

interface RequestRead {
  /** Keys below the request object. */
  readonly below: KeyPath;
  readonly members: readonly MemberOf[];
}

function under(read: RequestRead, keys: KeyPath): RequestRead {
  return {
    below: [...read.below, ...keys],
    members: read.members.map(({ root, path }) => ({ root, path: [...path, ...keys] })),
  };
}

/** More places than this for one expression are left out; it bounds the work on a long chain of defaults. */
const MAX_READS = 16;

function distinct(reads: readonly RequestRead[]): readonly RequestRead[] {
  return reads.length < 2 ? reads : [...new Map(reads.map((read) => [readKey(read), read])).values()].slice(0, MAX_READS);
}

const VARIABLE_IDS = new WeakMap<Variable, number>();
let lastVariableId = 0;

function readKey({ below, members }: RequestRead): string {
  return JSON.stringify([
    below,
    members.map(({ root, path }) => {
      const id = VARIABLE_IDS.get(root) ?? (lastVariableId += 1);
      VARIABLE_IDS.set(root, id);
      return [id, path];
    }),
  ]);
}

const REQUEST_READS = new WeakMap<TSESTree.Node, readonly RequestRead[]>();

/**
 * The places in a request object an expression may read: through bindings and
 * destructuring, a default (`(await req.json()) ?? {}`), and a binding filled
 * later (`let body; try { body = await req.json(); } catch {}`). Empty when
 * there is none.
 */
function requestReads(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): readonly RequestRead[] {
  if (depth > MAX_FLOW_DEPTH) {
    return [];
  }
  const node = peelChain(raw);
  const known = REQUEST_READS.get(node);
  if (known !== undefined) {
    return known;
  }
  // A binding met again inside its own write (`q = q || {}`) adds nothing there.
  REQUEST_READS.set(node, []);
  const reads = distinct(findRequestReads(node, sourceCode, depth));
  REQUEST_READS.set(node, reads);
  return reads;
}

/** True when `node` may be a request object, a part of one, or its parsed body. */
export function isPartOfRequest(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  return requestReads(node, sourceCode).length > 0;
}

function findRequestReads(node: TSESTree.Node, sourceCode: SourceCode, depth: number): readonly RequestRead[] {
  const next = (inner: TSESTree.Node): readonly RequestRead[] => requestReads(inner, sourceCode, depth + 1);
  /** `same(req.body)`, `box.body`: the object a function of the file gives back, or a literal holds. */
  const handedOver = (): readonly RequestRead[] => {
    const held = flowStep(node, node, sourceCode, 'taint')?.node ?? declaredEntry(node, sourceCode);
    return held === null ? [] : next(held);
  };
  switch (node.type) {
    case AST_NODE_TYPES.AwaitExpression:
      return next(node.argument);
    case AST_NODE_TYPES.LogicalExpression:
      return node.operator === '&&' ? next(node.right) : [...next(node.left), ...next(node.right)];
    case AST_NODE_TYPES.ConditionalExpression:
      return [...next(node.consequent), ...next(node.alternate)];
    case AST_NODE_TYPES.CallExpression: {
      const callee = peelChain(node.callee);
      if (callee.type !== AST_NODE_TYPES.MemberExpression) {
        return handedOver();
      }
      const method = memberKey(callee);
      if (method === 'catch' || method === 'finally') {
        return next(callee.object);
      }
      if (method === 'text') {
        // `JSON.parse(await req.text())`: the text itself is a string, what is parsed from it is a body.
        return next(callee.object).some(({ below }) => below.length === 0) ? [{ below: ['text'], members: [] }] : [];
      }
      const parsed = parsedSource(node, callee, sourceCode);
      // The parsed value is a new object, so nothing done to the request changes it.
      return parsed !== null && next(parsed).length > 0 ? [{ below: ['body'], members: [] }] : [];
    }
    case AST_NODE_TYPES.MemberExpression: {
      const key = memberKey(node);
      const holders = next(node.object).map((holder) => under(holder, [key]));
      if (holders.length > 0) {
        return holders;
      }
      if (key === null || !REQUEST_MEMBERS.has(key)) {
        return handedOver();
      }
      const object = peelChain(node.object);
      const root = object.type === AST_NODE_TYPES.Identifier ? variableOf(object, sourceCode) : null;
      return [{ below: [], members: root === null ? [] : [{ root, path: [key] }] }];
    }
    case AST_NODE_TYPES.Identifier: {
      const variable = variableOf(node, sourceCode);
      const whole = variable === null ? [] : [{ root: variable, path: [] }];
      if (REQUEST_NAMES.has(node.name) || handlerRole(node, sourceCode) === 'request') {
        return [{ below: [], members: whole }];
      }
      if (variable === null) {
        return [];
      }
      const reads = neverReassigned(variable)
        ? declarationReads(variable, sourceCode, depth + 1)
        : writtenReads(variable, node, sourceCode, depth + 1);
      return reads.map((read) => (read.members.length === 0 ? { ...read, members: whole } : read));
    }
    default:
      return [];
  }
}

/** The places in a request object a reassigned binding may hold at `read`. */
function writtenReads(
  variable: Variable,
  read: TSESTree.Identifier,
  sourceCode: SourceCode,
  depth: number,
): readonly RequestRead[] {
  const held = reachingValues(variable, read, sourceCode);
  if (held.length > 0) {
    return held.flatMap((value) => requestReads(value, sourceCode, depth));
  }
  // The writes are not placed in order (`body ??= {}`): any other value may have replaced the request's.
  const reads = [...declarationReads(variable, sourceCode, depth)];
  for (const reference of variable.references) {
    if (!reference.isWrite() || reference.init === true) {
      continue;
    }
    const value = reference.writeExpr == null ? null : peelChain(reference.writeExpr);
    const found = value === null ? [] : requestReads(value, sourceCode, depth);
    if (found.length === 0 && value?.type !== AST_NODE_TYPES.Literal && value?.type !== AST_NODE_TYPES.ObjectExpression) {
      return [];
    }
    reads.push(...found);
  }
  return reads;
}

/**
 * The places in a request object that `variable` is given by any write, its
 * declaration included. What is written on one of them is written on the
 * binding too. Empty for an object of its own (`await req.json()`).
 */
export function upstreamMembers(variable: Variable, sourceCode: SourceCode): readonly MemberOf[] {
  const written = variable.references.flatMap((reference) =>
    reference.isWrite() && reference.init !== true && reference.writeExpr != null
      ? requestReads(reference.writeExpr, sourceCode)
      : [],
  );
  return [...declarationReads(variable, sourceCode), ...written]
    .flatMap(({ members }) => members)
    .filter(({ root }) => root !== variable);
}

/** What `request.json()` or `JSON.parse(text)` parses, or null for any other call. */
function parsedSource(
  call: TSESTree.CallExpression,
  callee: TSESTree.MemberExpression,
  sourceCode: SourceCode,
): TSESTree.Node | null {
  const method = memberKey(callee);
  if (method === 'json') {
    return callee.object;
  }
  return method === 'parse' && isGlobal(peelChain(callee.object), 'JSON', sourceCode) ? (call.arguments[0] ?? null) : null;
}

/** True for `null`, `{}` or `() => ({})`: a value no other name leads to. */
function isEmptyDefault(node: TSESTree.Node): boolean {
  const value = peelChain(node);
  return (
    value.type === AST_NODE_TYPES.Literal ||
    (value.type === AST_NODE_TYPES.ObjectExpression && value.properties.length === 0) ||
    (value.type === AST_NODE_TYPES.ArrowFunctionExpression && isEmptyDefault(value.body))
  );
}

/**
 * True when `node` is a part of the request and nothing else, so that
 * `upstreamMembers` knows every place it can be written through: a member read,
 * a parsed body, or one of these with an empty default. False for a value that
 * another object or a function hands over (`box.body`, `same(req.body)`).
 */
function isPlainRequestRead(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): boolean {
  const node = peelChain(raw);
  const isPlain = (inner: TSESTree.Node): boolean => isPlainRequestRead(inner, sourceCode, depth + 1);
  if (depth > MAX_FLOW_DEPTH) {
    return false;
  }
  switch (node.type) {
    case AST_NODE_TYPES.AwaitExpression:
      return isPlain(node.argument);
    case AST_NODE_TYPES.LogicalExpression:
      return isPlain(node.left) && (isPlain(node.right) || isEmptyDefault(node.right));
    case AST_NODE_TYPES.CallExpression: {
      const callee = peelChain(node.callee);
      const handler = node.arguments[0];
      if (callee.type === AST_NODE_TYPES.MemberExpression && memberKey(callee) === 'catch') {
        return isPlain(callee.object) && handler !== undefined && isEmptyDefault(handler);
      }
      // A parsed body, or an object of another module that holds the request (`getContext().req`).
      return (
        isPartOfRequest(node, sourceCode) ||
        (localFunction(callee, sourceCode) === null &&
          !node.arguments.some((argument) => isPartOfRequest(argument, sourceCode)))
      );
    }
    case AST_NODE_TYPES.MemberExpression:
      return isPlain(node.object);
    case AST_NODE_TYPES.Identifier: {
      const variable = variableOf(node, sourceCode);
      if (variable === null) {
        return true;
      }
      // `const fallback = {}` is an object of the file, which can be written under that name.
      const isOwnObject =
        !isPartOfRequest(node, sourceCode) &&
        variable.references.some(({ writeExpr }) => writeExpr != null && isEmptyDefault(writeExpr));
      return !isOwnObject && isGivenByRequest(variable, sourceCode, depth + 1);
    }
    default:
      return node.type === AST_NODE_TYPES.ThisExpression;
  }
}

/** True when every value `variable` is given is a part of the request, or an empty one. */
export function isGivenByRequest(variable: Variable, sourceCode: SourceCode, depth = 0): boolean {
  const [def] = variable.defs;
  if (def === undefined || def.type === 'Parameter') {
    return true;
  }
  return (
    def.type === 'Variable' &&
    variable.references.every(({ writeExpr }) => {
      if (writeExpr == null) {
        return true;
      }
      const isWhole =
        writeExpr.parent?.type === AST_NODE_TYPES.VariableDeclarator ||
        writeExpr.parent?.type === AST_NODE_TYPES.AssignmentExpression;
      return isWhole && (isEmptyDefault(writeExpr) || isPlainRequestRead(writeExpr, sourceCode, depth));
    })
  );
}

/** The places in a request object the declaration of a binding gives it, whatever is assigned later. */
function declarationReads(variable: Variable, sourceCode: SourceCode, depth = 0): readonly RequestRead[] {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def === undefined) {
    return [];
  }
  if (def.type === 'Variable' && def.node.init !== null) {
    const keys = patternKeys(def.node.id, def.name);
    return requestReads(def.node.init, sourceCode, depth).map((read) => under(read, keys));
  }
  if (def.type !== 'Parameter' || !isFunctionNode(def.node)) {
    return [];
  }
  const param = def.node.params.find(
    ({ range }) => def.name.range[0] >= range[0] && def.name.range[1] <= range[1],
  );
  if (param === undefined) {
    return [];
  }
  const members: MemberOf[] = [{ root: variable, path: [] }];
  const keys = patternKeys(param, def.name);
  if (isRawFieldParameter(param, sourceCode)) {
    return [{ below: ['query', ...keys], members }];
  }
  // `({ query: { next } }) => ...`: the request object of a handler, taken apart in place.
  return keys.length > 0 && isRequestPattern(def.node, param, keys[0] ?? null, sourceCode) ? [{ below: keys, members }] : [];
}

/**
 * What `box.v` or `list[0]` was declared with in a `const` literal, even when
 * the object is changed later: a change is what the evidence is wanted for.
 */
function declaredEntry(node: TSESTree.Node, sourceCode: SourceCode): TSESTree.Node | null {
  if (node.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const object = peelChain(node.object);
  const variable = object.type === AST_NODE_TYPES.Identifier ? variableOf(object, sourceCode) : null;
  const def = variable?.defs[0];
  const key = memberKey(node);
  if (
    variable === null ||
    key === null ||
    !isConstBinding(variable) ||
    def?.type !== 'Variable' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init === null
  ) {
    return null;
  }
  const literal = peelChain(def.node.init);
  if (literal.type === AST_NODE_TYPES.ArrayExpression) {
    return literal.elements[Number(key)] ?? null;
  }
  if (literal.type !== AST_NODE_TYPES.ObjectExpression) {
    return null;
  }
  const entries = literal.properties.flatMap((property) =>
    property.type === AST_NODE_TYPES.Property && propertyKey(property) === key ? [property.value] : [],
  );
  return entries.at(-1) ?? null;
}

/** True for a place at or below `query`, `body` and the like, read directly off the request object. */
function isParsedField({ below }: RequestRead): boolean {
  const key = below.find((candidate) => candidate === null || !REQUEST_MEMBERS.has(candidate));
  return key != null && PARSED_FIELDS.has(key);
}

/**
 * The text of the expression a `typeof x === 'string'` test proves, and
 * whether the proof holds when the test is true; null for any other test.
 */
function provenText(test: TSESTree.Node, sourceCode: SourceCode): { text: string; whenTrue: boolean } | null {
  const node = peelChain(test);
  if (node.type !== AST_NODE_TYPES.BinaryExpression || !/^[!=]==?$/u.test(node.operator)) {
    return null;
  }
  const [left, right] =
    node.left.type === AST_NODE_TYPES.Literal ? [node.right, node.left] : [node.left, node.right];
  return left.type === AST_NODE_TYPES.UnaryExpression &&
    left.operator === 'typeof' &&
    right.type === AST_NODE_TYPES.Literal &&
    right.value === 'string'
    ? { text: squash(sourceCode.getText(peelChain(left.argument))), whenTrue: node.operator.startsWith('=') }
    : null;
}

/**
 * True when `left` proves that `right` is a string in `left && right`. With
 * further terms between the two (`typeof q === 'string' && q.length > 0 && q`)
 * only a binding that is never reassigned is sure to hold the same value.
 */
function leftProvesRight(left: TSESTree.Node, right: TSESTree.Node, sourceCode: SourceCode): boolean {
  const text = squash(sourceCode.getText(right));
  const isProof = (term: TSESTree.Node): boolean => {
    const proven = provenText(term, sourceCode);
    return proven?.whenTrue === true && proven.text === text;
  };
  if (isProof(left)) {
    return true;
  }
  const variable = right.type === AST_NODE_TYPES.Identifier ? variableOf(right, sourceCode) : null;
  if (variable === null || !neverReassigned(variable)) {
    return false;
  }
  let rest = peelChain(left);
  while (rest.type === AST_NODE_TYPES.LogicalExpression && rest.operator === '&&') {
    if (isProof(rest.right)) {
      return true;
    }
    rest = peelChain(rest.left);
  }
  return isProof(rest);
}

/** What the guards of the file prove about a value where it is read. */
export interface StringProofs {
  /** True when the request member read at `member` is a string there. */
  readonly member: (member: TSESTree.Node) => boolean;
  /** True when the binding read at `read` holds a string there. */
  readonly name: (variable: Variable, read: TSESTree.Identifier) => boolean;
}

/**
 * Looks for evidence that `read` may be a raw request field, and collects
 * the names the value goes by on the way. Evidence ends at a read that
 * `isString` says was proven to be a string.
 */
export function rawEvidence(
  read: TSESTree.Node,
  sourceCode: SourceCode,
  isString: StringProofs,
): Evidence {
  const names = new Set<Variable>();
  const members: MemberOf[] = [];
  /** Keyed by node, not by binding: `x = x || '/'` reads `x` again, with the value it had before. */
  const visited = new Map<TSESTree.Node, boolean>();
  const settling = new Set<Variable>();

  const visit = (raw: TSESTree.Node, depth: number): boolean => {
    const node = peelChain(raw);
    const known = visited.get(node);
    if (known !== undefined || depth > 2 * MAX_FLOW_DEPTH) {
      return known ?? false;
    }
    visited.set(node, false);
    const result = node.type === AST_NODE_TYPES.Identifier ? visitName(node, depth) : visitValue(node, depth);
    visited.set(node, result);
    return result;
  };

  const takeMembers = (reads: readonly RequestRead[]): boolean => {
    const fields = reads.filter(isParsedField);
    members.push(...fields.flatMap((field) => field.members));
    return fields.length > 0;
  };

  const visitValue = (node: TSESTree.Node, depth: number): boolean => {
    // The operands of these are visited one by one, each with its own proof.
    const isChoice = node.type === AST_NODE_TYPES.LogicalExpression || node.type === AST_NODE_TYPES.ConditionalExpression;
    const reads = isChoice ? [] : requestReads(node, sourceCode);
    if (reads.some(isParsedField)) {
      return !isString.member(node) && takeMembers(reads);
    }
    switch (node.type) {
      case AST_NODE_TYPES.LogicalExpression: {
        if (node.operator !== '&&') {
          const left = visit(node.left, depth + 1);
          return visit(node.right, depth + 1) || left;
        }
        // The left of `&&` is only the value when it is falsy, and an array or object never is.
        return !leftProvesRight(node.left, peelChain(node.right), sourceCode) && visit(node.right, depth + 1);
      }
      case AST_NODE_TYPES.ConditionalExpression: {
        const proven = provenText(node.test, sourceCode);
        const [string, other] =
          proven?.whenTrue === false ? [node.alternate, node.consequent] : [node.consequent, node.alternate];
        if (proven !== null && squash(sourceCode.getText(peelChain(string))) === proven.text) {
          return visit(other, depth + 1);
        }
        const left = visit(node.consequent, depth + 1);
        return visit(node.alternate, depth + 1) || left;
      }
      default: {
        // `forward(x)`, `{ v: x }.v`, `Promise.resolve(x)`: the value it holds exactly.
        const held = flowStep(node, node, sourceCode, 'taint')?.node ?? declaredEntry(node, sourceCode);
        return held !== null && visit(held, depth + 1);
      }
    }
  };

  const visitName = (node: TSESTree.Identifier, depth: number): boolean => {
    const variable = variableOf(node, sourceCode);
    const raw = variable !== null && holdsRaw(variable, node, depth) && !isString.name(variable, node);
    if (raw) {
      names.add(variable);
    }
    return raw;
  };

  const holdsRaw = (variable: Variable, node: TSESTree.Identifier, depth: number): boolean => {
    if (neverReassigned(variable)) {
      const def = variable.defs[0];
      if (def?.type === 'Variable' && def.node.id.type === AST_NODE_TYPES.Identifier && def.node.init !== null) {
        return visit(def.node.init, depth + 1);
      }
      if (takeMembers(declarationReads(variable, sourceCode))) {
        return true;
      }
      const step = flowStep(node, node, sourceCode, 'taint');
      return step !== null && visit(step.node, depth + 1);
    }
    const held = reachingValues(variable, node, sourceCode);
    // Every value is visited, so the names behind each of them are collected.
    return held.length > 0
      ? held.map((value) => visit(value, depth + 1)).some(Boolean)
      : isRawThroughout(variable, depth);
  };

  /**
   * For a binding whose writes are not placed in order (`let { next: x } =
   * req.query; x = x || '/'`, `x ??= '/'`): raw when some write is and every
   * other one is raw or a literal. `x = String(x)` ends the evidence.
   */
  const isRawThroughout = (variable: Variable, depth: number): boolean => {
    if (settling.has(variable)) {
      return true;
    }
    settling.add(variable);
    const def = variable.defs[0];
    const written: (TSESTree.Node | null)[] = variable.references
      .filter((reference) => reference.isWrite() && reference.init !== true)
      .map((reference) => reference.writeExpr ?? null);
    let raw = takeMembers(declarationReads(variable, sourceCode));
    if (!raw) {
      if (def?.type !== 'Variable' || (def.node.id.type !== AST_NODE_TYPES.Identifier && def.node.init !== null)) {
        return false;
      }
      if (def.node.init !== null) {
        written.push(def.node.init);
      }
    }
    for (const value of written) {
      const isRaw = value !== null && visit(value, depth + 1);
      if (!isRaw && (value === null || peelChain(value).type !== AST_NODE_TYPES.Literal)) {
        return false;
      }
      raw ||= isRaw;
    }
    return raw;
  };

  return { raw: visit(read, 0), names, members };
}
