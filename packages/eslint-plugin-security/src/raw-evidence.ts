import { variableOf } from '@noctcore/eslint-utils';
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
 * schema's output), a route parameter, a header, and a plain function
 * parameter, about which nothing is known.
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

/** The place in a request object an expression reads, through `const` bindings and destructuring, or null. */
function requestRead(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): RequestRead | null {
  if (depth > MAX_FLOW_DEPTH) {
    return null;
  }
  const node = peelChain(raw);
  switch (node.type) {
    case AST_NODE_TYPES.AwaitExpression:
      return requestRead(node.argument, sourceCode, depth + 1);
    case AST_NODE_TYPES.CallExpression: {
      const parsed = parsedSource(node, sourceCode);
      const source = parsed === null ? null : requestRead(parsed, sourceCode, depth + 1);
      // The parsed value is a new object, so nothing done to the request changes it.
      return source === null ? null : { below: ['body'], members: [] };
    }
    case AST_NODE_TYPES.MemberExpression: {
      const key = memberKey(node);
      const holder = requestRead(node.object, sourceCode, depth + 1);
      if (key !== null && REQUEST_MEMBERS.has(key)) {
        const object = peelChain(node.object);
        const root = object.type === AST_NODE_TYPES.Identifier ? variableOf(object, sourceCode) : null;
        return {
          below: [],
          members: holder !== null ? under(holder, [key]).members : root === null ? [] : [{ root, path: [key] }],
        };
      }
      return holder === null ? null : under(holder, [key]);
    }
    case AST_NODE_TYPES.Identifier: {
      const variable = variableOf(node, sourceCode);
      const whole = variable === null ? [] : [{ root: variable, path: [] }];
      if (REQUEST_NAMES.has(node.name) || handlerRole(node, sourceCode) === 'request') {
        return { below: [], members: whole };
      }
      if (variable === null || !neverReassigned(variable)) {
        return null;
      }
      const declared = declarationRead(variable, sourceCode, depth + 1);
      return declared !== null && declared.members.length === 0 ? { ...declared, members: whole } : declared;
    }
    default:
      return null;
  }
}

/** What `request.json()` or `JSON.parse(text)` parses, or null for any other call. */
function parsedSource(call: TSESTree.CallExpression, sourceCode: SourceCode): TSESTree.Node | null {
  const callee = peelChain(call.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const method = memberKey(callee);
  if (method === 'json') {
    return callee.object;
  }
  return method === 'parse' && isGlobal(peelChain(callee.object), 'JSON', sourceCode) ? (call.arguments[0] ?? null) : null;
}

/** The place in a request object the declaration of a binding gives it, whatever is assigned later. */
function declarationRead(variable: Variable, sourceCode: SourceCode, depth = 0): RequestRead | null {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def === undefined) {
    return null;
  }
  if (def.type === 'Variable' && def.node.init !== null) {
    const read = requestRead(def.node.init, sourceCode, depth);
    return read === null ? null : under(read, patternKeys(def.node.id, def.name));
  }
  if (def.type !== 'Parameter') {
    return null;
  }
  const whole: MemberOf[] = [{ root: variable, path: [] }];
  if (isRawFieldParameter(def.name, sourceCode)) {
    return { below: ['query'], members: whole };
  }
  // `({ query: { next } }) => ...`: the first parameter of a handler, taken apart in place.
  const [first] = def.node.params;
  const inFirst =
    first !== undefined &&
    first !== def.name &&
    def.name.range[0] >= first.range[0] &&
    def.name.range[1] <= first.range[1];
  return inFirst ? { below: patternKeys(first, def.name), members: whole } : null;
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

function isParsedField(read: RequestRead | null): read is RequestRead {
  return read !== null && read.below.some((key) => key !== null && PARSED_FIELDS.has(key));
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
  const { left, right } = node;
  return left.type === AST_NODE_TYPES.UnaryExpression &&
    left.operator === 'typeof' &&
    right.type === AST_NODE_TYPES.Literal &&
    right.value === 'string'
    ? { text: squash(sourceCode.getText(peelChain(left.argument))), whenTrue: node.operator.startsWith('=') }
    : null;
}

/**
 * Looks for evidence that `read` may be a raw request field, and collects
 * the names the value goes by on the way. `isProvenString` is asked about each
 * read of a request member; a yes ends the evidence there.
 */
export function rawEvidence(
  read: TSESTree.Node,
  sourceCode: SourceCode,
  isProvenString: (member: TSESTree.Node) => boolean,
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

  const takeMembers = (found: RequestRead | null): boolean => {
    if (!isParsedField(found)) {
      return false;
    }
    members.push(...found.members);
    return true;
  };

  const visitValue = (node: TSESTree.Node, depth: number): boolean => {
    const field = requestRead(node, sourceCode);
    if (isParsedField(field)) {
      return !isProvenString(node) && takeMembers(field);
    }
    switch (node.type) {
      case AST_NODE_TYPES.LogicalExpression: {
        if (node.operator !== '&&') {
          const left = visit(node.left, depth + 1);
          return visit(node.right, depth + 1) || left;
        }
        // The left of `&&` is only the value when it is falsy, and an array or object never is.
        const proven = provenText(node.left, sourceCode);
        const right = squash(sourceCode.getText(peelChain(node.right)));
        return !(proven?.whenTrue === true && proven.text === right) && visit(node.right, depth + 1);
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
    const raw = variable !== null && holdsRaw(variable, node, depth);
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
      if (takeMembers(declarationRead(variable, sourceCode))) {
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
    let raw = takeMembers(declarationRead(variable, sourceCode));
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
