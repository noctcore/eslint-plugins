import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import {
  constInitOf,
  calleeText,
  matchesVocabulary,
  type SourceVocabulary,
  squash,
  toVocabulary,
  unwrapExpression,
  withMayShadow,
} from '../utils';
import { handlerRole } from '../value-flow';

const RULE_NAME = 'no-timing-unsafe-compare';

export interface NoTimingUnsafeCompareOptions {
  /**
   * Expressions (source text) that hold a secret the rule cannot derive on its
   * own: `process.env.API_KEY`, `config.webhookSecret`. An entry ending in `()`
   * matches any call to that callee (`getApiKey()`). Default: none.
   */
  readonly secretSources?: readonly string[];
  /**
   * Also report a secret compared with another secret, such as a blind index
   * computed now against the one stored on a row. The double-HMAC pattern (both
   * sides minted by `createHmac` in the same function under one proven key)
   * stays silent. Default: `false`.
   */
  readonly bothSecret?: boolean;
}

type RuleOptions = [NoTimingUnsafeCompareOptions];
type MessageIds = 'timingUnsafeCompare' | 'timingUnsafeCompareBothSecret';

/*
 * Timing-attack precision. `===` on strings, and `Buffer#equals`, return at the
 * first differing byte, so how long a rejection takes says how much of a forged
 * signature was right. Against a webhook or signed-cookie check that is a byte-
 * by-byte forgery oracle. `crypto.timingSafeEqual` exists for exactly this.
 *
 * `eslint-plugin-security`'s `detect-possible-timing-attacks` guesses from names
 * (`password`, `token`, `secret`) and fires on `if (token === undefined)`, which
 * is why it is usually off. This rule decides by provenance instead. A value is
 * a secret only when the AST shows where it came from:
 *  - `.digest(...)` on a chain rooted at `createHmac(...)`, through `.update(...)`
 *    calls and `const` bindings (`const h = createHmac(...); h.update(b); h.digest()`);
 *  - the result of `crypto.subtle.sign(...)`;
 *  - an expression named in `secretSources`;
 *  - any of those through `Buffer.from(x)`, `new Uint8Array(x)`, `x.toString(...)`,
 *    `x.toLowerCase()` / `x.toUpperCase()`, and an in-file `const`.
 * A comparison is reported when exactly one side is a secret and the other is not
 * a static value. Deliberately left alone:
 *  - `createHash(...)` digests. An unkeyed hash is not a secret: ETags, cache
 *    keys, content addressing and integrity checks compare them all day, and
 *    learning a stored SHA-256 does not reveal what was hashed.
 *  - a secret against a literal, `undefined`, `null` or a static template:
 *    there is nothing forged to measure.
 *  - a secret against another secret, as in the double-HMAC pattern
 *    (`hmac(k, a) === hmac(k, b)`), a documented timing-attack mitigation.
 *    With `bothSecret` on, two secrets are reported too (a computed blind index
 *    against a stored one, two configured sources), and only the double-HMAC
 *    shape stays silent: both sides are digests of `createHmac` calls in the
 *    same function under the same key, proven a server-fixed value
 *    (`isServerFixed`): built only from literals, globals and `const` bindings
 *    whose initializers pass the same test, with no parameter, import, `let`
 *    or request read anywhere in it. Under such a key the attacker cannot
 *    choose the bytes being compared; a stored digest, a digest under another
 *    or a fresh key, or a key the caller could influence gives no such cover.
 *  - `secret.length === other.length`: the length guard `timingSafeEqual` needs.
 * `timingSafeEqual` without a length guard is not checked: equal lengths often
 * hold by construction (both sides digested, a validated fixed-length header),
 * and the AST cannot see that.
 */

const COMPARISON_OPERATORS: ReadonlySet<string> = new Set(['===', '!==', '==', '!=']);
/** Methods that return the same secret in another encoding. */
const ENCODING_METHODS: ReadonlySet<string> = new Set(['toString', 'toLowerCase', 'toUpperCase']);
/** Constructors that wrap the same secret bytes. */
const BYTE_CONSTRUCTORS: ReadonlySet<string> = new Set(['Uint8Array', 'Buffer']);
const MAX_RESOLVE_DEPTH = 8;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    secretSources: { type: 'array', items: { type: 'string' }, uniqueItems: true },
    bothSecret: {
      type: 'boolean',
      description:
        'Also report a secret compared with another secret. The double-HMAC pattern stays silent: both sides minted by `createHmac` in the same function under the same key, proven server-fixed (built from literals, globals and `const` bindings only; never a parameter, an import, a `let`, a fresh call or a request read).',
    },
  },
};

interface SecretContext {
  readonly sources: SourceVocabulary;
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
}

function memberName(node: TSESTree.Node): string | undefined {
  return node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.property.type === AST_NODE_TYPES.Identifier
    ? node.property.name
    : undefined;
}

/** True when `raw` is an HMAC object: `createHmac(...)`, optionally fed through `.update(...)`. */
function isHmacChain(raw: TSESTree.Expression, ctx: SecretContext, depth: number): boolean {
  const node = unwrapExpression(raw);
  if (depth > MAX_RESOLVE_DEPTH) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const init = constInitOf(node, ctx.sourceCode);
    return init !== undefined && isHmacChain(init, ctx, depth + 1);
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const { callee } = node;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name === 'createHmac';
  }
  const method = memberName(callee);
  if (method === 'createHmac') {
    return true;
  }
  return (
    method === 'update' &&
    callee.type === AST_NODE_TYPES.MemberExpression &&
    isHmacChain(callee.object, ctx, depth + 1)
  );
}

/** True when `raw` is `…subtle.sign(...)`, the Web Crypto signer. */
function isSubtleSign(node: TSESTree.CallExpression): boolean {
  const { callee } = node;
  if (memberName(callee) !== 'sign' || callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const receiver = callee.object;
  return (
    (receiver.type === AST_NODE_TYPES.Identifier && receiver.name === 'subtle') ||
    memberName(receiver) === 'subtle'
  );
}

/** True when the AST proves `raw` holds a secret: a MAC, a signature, or a configured source. */
function isSecret(raw: TSESTree.Expression, ctx: SecretContext, depth: number): boolean {
  const node = unwrapExpression(raw);
  if (matchesVocabulary(node, ctx.sources, ctx.sourceCode)) {
    return true;
  }
  if (depth > MAX_RESOLVE_DEPTH) {
    return false;
  }
  const secret = (child: TSESTree.CallExpressionArgument | undefined): boolean =>
    child !== undefined &&
    child.type !== AST_NODE_TYPES.SpreadElement &&
    isSecret(child, ctx, depth + 1);

  switch (node.type) {
    case AST_NODE_TYPES.Identifier: {
      const init = constInitOf(node, ctx.sourceCode);
      return init !== undefined && secret(init);
    }
    case AST_NODE_TYPES.NewExpression:
      return (
        node.callee.type === AST_NODE_TYPES.Identifier &&
        BYTE_CONSTRUCTORS.has(node.callee.name) &&
        secret(node.arguments[0])
      );
    case AST_NODE_TYPES.CallExpression: {
      const { callee } = node;
      if (callee.type !== AST_NODE_TYPES.MemberExpression) {
        return false;
      }
      const method = memberName(callee);
      if (method === 'digest') {
        return isHmacChain(callee.object, ctx, depth + 1);
      }
      if (method !== undefined && ENCODING_METHODS.has(method)) {
        return secret(callee.object);
      }
      if (
        method === 'from' &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        callee.object.name === 'Buffer'
      ) {
        return secret(node.arguments[0]);
      }
      return isSubtleSign(node);
    }
    default:
      return false;
  }
}

/**
 * The `createHmac(...)` call a secret was digested from, through the same
 * encodings and `const` bindings `isSecret` follows. `undefined` for any other
 * kind of secret (a configured source, a Web Crypto signature).
 */
function hmacOrigin(raw: TSESTree.Expression, ctx: SecretContext, depth: number): TSESTree.CallExpression | undefined {
  const node = unwrapExpression(raw);
  if (depth > MAX_RESOLVE_DEPTH) {
    return undefined;
  }
  const next = (child: TSESTree.Node | undefined): TSESTree.CallExpression | undefined =>
    child === undefined || child.type === AST_NODE_TYPES.SpreadElement
      ? undefined
      : hmacOrigin(child as TSESTree.Expression, ctx, depth + 1);

  switch (node.type) {
    case AST_NODE_TYPES.Identifier:
      return next(constInitOf(node, ctx.sourceCode));
    case AST_NODE_TYPES.NewExpression:
      return node.callee.type === AST_NODE_TYPES.Identifier && BYTE_CONSTRUCTORS.has(node.callee.name)
        ? next(node.arguments[0])
        : undefined;
    case AST_NODE_TYPES.CallExpression: {
      const { callee } = node;
      if (callee.type === AST_NODE_TYPES.Identifier) {
        return callee.name === 'createHmac' ? node : undefined;
      }
      if (callee.type !== AST_NODE_TYPES.MemberExpression) {
        return undefined;
      }
      const method = memberName(callee);
      if (method === 'createHmac') {
        return node;
      }
      if (method === 'digest' || method === 'update' || (method !== undefined && ENCODING_METHODS.has(method))) {
        return next(callee.object);
      }
      if (method === 'from' && callee.object.type === AST_NODE_TYPES.Identifier && callee.object.name === 'Buffer') {
        return next(node.arguments[0]);
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** The nearest function around `node`, or the program. */
function enclosingScope(node: TSESTree.Node): TSESTree.Node {
  let current = node.parent;
  while (current !== undefined) {
    if (
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.Program
    ) {
      return current;
    }
    current = current.parent;
  }
  return node;
}

/** Names that hold what the caller sent, wherever they appear in a key. */
const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'body', 'query', 'params', 'headers']);
/** Members that hold what the caller sent, on any object (`ctx.request`, `context.req`, `lastRequest.body`). */
const REQUEST_MEMBERS: ReadonlySet<string> = new Set(['request', 'req', 'body', 'query', 'params', 'headers', 'cookies']);
/** Members of a Koa-style `ctx` that hold what the caller sent. */
const CONTEXT_REQUEST_MEMBERS: ReadonlySet<string> = new Set(['request', 'req', 'query', 'body', 'params', 'headers']);
const MAX_KEY_DEPTH = 8;

type Variable = TSESLint.Scope.Variable;

function variableOf(node: TSESTree.Identifier, ctx: SecretContext): Variable | null {
  return ASTUtils.findVariable(ctx.sourceCode.getScope(node), node);
}

/** True when a name is not declared in this file: unresolved, or a library global with no definition (`globalThis`). */
function isGlobalName(node: TSESTree.Identifier, ctx: SecretContext): boolean {
  const variable = variableOf(node, ctx);
  return variable === null || variable.defs.length === 0;
}

/** True when an identifier is read as a value here, not a property key, a type name or a declaration. */
function isValueRead(node: TSESTree.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) {
    return false;
  }
  switch (parent.type) {
    case AST_NODE_TYPES.MemberExpression:
      return parent.object === node || parent.computed;
    case AST_NODE_TYPES.Property:
      return parent.value === node || (parent.computed && parent.key === node);
    case AST_NODE_TYPES.MethodDefinition:
    case AST_NODE_TYPES.PropertyDefinition:
      return parent.computed && parent.key === node;
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init === node;
    case AST_NODE_TYPES.LabeledStatement:
    case AST_NODE_TYPES.BreakStatement:
    case AST_NODE_TYPES.ContinueStatement:
    case AST_NODE_TYPES.ImportSpecifier:
    case AST_NODE_TYPES.ImportDefaultSpecifier:
    case AST_NODE_TYPES.ImportNamespaceSpecifier:
    case AST_NODE_TYPES.ExportSpecifier:
      return false;
    default:
      return (
        !parent.type.startsWith('TS') ||
        parent.type === AST_NODE_TYPES.TSAsExpression ||
        parent.type === AST_NODE_TYPES.TSNonNullExpression ||
        parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
        parent.type === AST_NODE_TYPES.TSTypeAssertion
      );
  }
}

/** The root identifier of a member chain, and whether any link on the way reads the request. */
function memberRoot(node: TSESTree.MemberExpression): { root: TSESTree.Node; readsRequestMember: boolean } {
  let current: TSESTree.Expression = node;
  let readsRequestMember = false;
  let last: TSESTree.MemberExpression | undefined;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    last = current;
    const name = memberName(current);
    if (name !== undefined && REQUEST_MEMBERS.has(name) && current.object.type !== AST_NODE_TYPES.ThisExpression) {
      readsRequestMember = true;
    }
    current = unwrapExpression(current.object);
  }
  if (current.type === AST_NODE_TYPES.Identifier && current.name === 'ctx' && last !== undefined) {
    readsRequestMember ||= CONTEXT_REQUEST_MEMBERS.has(memberName(last) ?? '');
  }
  return { root: current, readsRequestMember };
}

/** True when an identifier names the request: by name, or as a handler's request parameter. */
function isRequestIdentifier(node: TSESTree.Identifier, ctx: SecretContext): boolean {
  return REQUEST_NAMES.has(node.name) || handlerRole(node, ctx.sourceCode) === 'request';
}

/** Methods that change the object they are called on. */
const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'fill',
  'sort',
  'reverse',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
  'assign',
  'append',
  'write',
  'writeUInt8',
  'swap16',
  'swap32',
  'swap64',
]);
/** Calls a binding may be passed to without being changed by them. */
const READING_CALLEES: ReadonlySet<string> = new Set([
  'createHmac',
  'crypto.createHmac',
  'Buffer.from',
  'String',
  'Object.freeze',
  'Object.isFrozen',
]);

/**
 * True when the contents behind a `const` may change after it is declared, so
 * the binding check alone cannot prove the value: anywhere in the file, a
 * mutating method on it or on a member of it (`keys.push(...)`,
 * `cfg.list.splice(...)`), an assignment, update or `delete` on a member of it
 * (`box[0] = ...`, `cfg.macKey = ...`), passing it to any call but a reading
 * one (`Object.assign(cfg, ...)`, `Object.defineProperty(cfg, ...)`, a helper),
 * or letting it escape into another binding, property, array, return or spread.
 */
function isReadingCallee(callee: TSESTree.Node): boolean {
  const text = calleeText(callee);
  return text !== null && (READING_CALLEES.has(text) || text.startsWith('console.'));
}

/** Climbs wrappers that do not change what a value is: `as`, `!`, `satisfies`, `?.`. */
function climbWrappers(start: TSESTree.Node): TSESTree.Node {
  let node = start;
  while (
    node.parent !== undefined &&
    (node.parent.type === AST_NODE_TYPES.TSAsExpression ||
      node.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      node.parent.type === AST_NODE_TYPES.TSTypeAssertion ||
      node.parent.type === AST_NODE_TYPES.ChainExpression)
  ) {
    node = node.parent;
  }
  return node;
}

/**
 * True when the place `start` (a binding read, or a member chain on it) sits
 * in lets its contents change: a write to it, a mutating method called on it,
 * passing it to any call but a reading one, or an escape into another binding,
 * property, array, return value or spread, where something else could change it.
 */
function placeMayChange(start: TSESTree.Node): boolean {
  let node = climbWrappers(start);
  // Climb the member chain: `cfg.a.b`.
  let climbed = false;
  while (node.parent?.type === AST_NODE_TYPES.MemberExpression && node.parent.object === node) {
    node = climbWrappers(node.parent);
    climbed = true;
  }
  const parent = node.parent;
  if (parent === undefined) {
    return true;
  }
  if (
    (parent.type === AST_NODE_TYPES.AssignmentExpression && parent.left === node) ||
    parent.type === AST_NODE_TYPES.UpdateExpression ||
    (parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'delete') ||
    ((parent.type === AST_NODE_TYPES.ForInStatement || parent.type === AST_NODE_TYPES.ForOfStatement) && parent.left === node)
  ) {
    return true;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression || parent.type === AST_NODE_TYPES.NewExpression) {
    if (parent.callee === node) {
      // A method on the chain: only a mutating one changes it (`keys.push`).
      return climbed && node.type === AST_NODE_TYPES.MemberExpression && MUTATING_METHODS.has(memberName(node) ?? '');
    }
    return !isReadingCallee(parent.callee);
  }
  return !(
    parent.type === AST_NODE_TYPES.BinaryExpression ||
    parent.type === AST_NODE_TYPES.TemplateLiteral ||
    parent.type === AST_NODE_TYPES.LogicalExpression ||
    parent.type === AST_NODE_TYPES.ConditionalExpression ||
    parent.type === AST_NODE_TYPES.IfStatement ||
    parent.type === AST_NODE_TYPES.UnaryExpression
  );
}

function contentsMayChange(variable: Variable): boolean {
  return variable.references.some((reference) => reference.init !== true && placeMayChange(reference.identifier));
}

/** The global a member path or name is rooted at, as the write check keys it: `process.env` or the name. */
/** Names of the global object itself: `global.process` is `process`. */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(['global', 'globalThis', 'window', 'self']);
/** Marks every global as written: the global object itself was aliased or handed over. */
const ALL_GLOBALS = '*';

/**
 * The global path a member chain or name reads, outermost name first, with any
 * leading `global.` / `globalThis.` / `window.` / `self.` dropped, or
 * `undefined` when it does not start at an undeclared name. A bare global
 * object gives an empty path.
 */
/** The static key of a member: `a.b`, `a['b']` and `` a[`b`] `` give `b`; a runtime key gives `undefined`. */
function staticMemberKey(node: TSESTree.MemberExpression): string | undefined {
  if (!node.computed) {
    return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : undefined;
  }
  const { property } = node;
  if (property.type === AST_NODE_TYPES.Literal && typeof property.value === 'string') {
    return property.value;
  }
  if (property.type === AST_NODE_TYPES.TemplateLiteral && property.expressions.length === 0) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

interface GlobalPathInfo {
  readonly path: string[];
  /** True when a runtime key cut the path: it names the object above that key. */
  readonly truncated: boolean;
}

/**
 * The global path a member chain or name reaches, outermost name first, with
 * any leading `global.` / `globalThis.` / `window.` / `self.` dropped, or
 * `undefined` when it does not start at an undeclared name. Static bracket
 * keys count as names (`process['env']`). A runtime key (`process.env[k]`)
 * cuts the path to the object above it, so a write through it counts as a
 * write to that whole object. A bare global object gives an empty path.
 */
function globalPathInfo(node: TSESTree.Node, ctx: SecretContext): GlobalPathInfo | undefined {
  let current = unwrapExpression(node as TSESTree.Expression);
  let names: string[] = [];
  let truncated = false;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    const name = staticMemberKey(current);
    if (name === undefined) {
      names = [];
      truncated = true;
    } else {
      names.unshift(name);
    }
    current = unwrapExpression(current.object);
  }
  if (current.type !== AST_NODE_TYPES.Identifier || !isGlobalName(current, ctx)) {
    return undefined;
  }
  const path = [current.name, ...names];
  while (path.length > 0 && GLOBAL_OBJECT_NAMES.has(path[0] ?? '')) {
    path.shift();
  }
  return { path, truncated };
}

function globalPath(node: TSESTree.Node, ctx: SecretContext): string[] | undefined {
  return globalPathInfo(node, ctx)?.path;
}

/** The key the write check uses for a global path: `process.env`, the name, or every global. */
function globalRootKey(node: TSESTree.Node, ctx: SecretContext): string | undefined {
  const path = globalPath(node, ctx);
  if (path === undefined) {
    return undefined;
  }
  const [first, second] = path;
  if (first === undefined) {
    return ALL_GLOBALS;
  }
  return first === 'process' && (second === 'env' || second === undefined) ? 'process.env' : first;
}

const writtenGlobalsCache = new WeakMap<TSESTree.Program, ReadonlySet<string>>();

/**
 * Globals this file writes, anywhere: an assignment, update or `delete` on a
 * path rooted at one, through `global.` / `globalThis.` too (`process.env.MAC =
 * ...` marks all of `process.env`); a bare global name handed to a call other
 * than a reading one; and `process.env` or the global object used anywhere
 * but as the object of a member read (an alias, a call argument, a spread),
 * which marks `process.env` or every global.
 */
function writtenGlobals(ctx: SecretContext): ReadonlySet<string> {
  const program = ctx.sourceCode.ast;
  const cached = writtenGlobalsCache.get(program);
  if (cached !== undefined) {
    return cached;
  }
  const written = new Set<string>();
  const mark = (target: TSESTree.Node): void => {
    const key = globalRootKey(target, ctx);
    if (key !== undefined) {
      written.add(key);
      if (key === 'process.env') {
        written.add('process');
      }
    }
  };
  const visit = (node: TSESTree.Node): void => {
    if (node.type === AST_NODE_TYPES.AssignmentExpression) {
      mark(node.left);
    } else if (node.type === AST_NODE_TYPES.UpdateExpression) {
      mark(node.argument);
    } else if (node.type === AST_NODE_TYPES.UnaryExpression && node.operator === 'delete') {
      mark(node.argument);
    } else if ((node.type === AST_NODE_TYPES.CallExpression || node.type === AST_NODE_TYPES.NewExpression) && !isReadingCallee(node.callee)) {
      // Only the global object itself handed over (`Object.assign(process.env, x)`);
      // a string read from it (`connect(process.env.URL)`) cannot change it.
      for (const argument of node.arguments) {
        if (argument.type === AST_NODE_TYPES.SpreadElement) {
          continue;
        }
        const value = unwrapExpression(argument);
        if (value.type === AST_NODE_TYPES.Identifier) {
          mark(value);
        }
      }
    }
    // `process.env` or the global object used as a value, not just read from
    // (`const vars = process.env`, `Object.assign(global.process.env, x)`,
    // `const g = globalThis`): whatever holds it now can write it.
    if ((node.type === AST_NODE_TYPES.Identifier && isValueRead(node)) || node.type === AST_NODE_TYPES.MemberExpression) {
      const info = globalPathInfo(node, ctx);
      const path = info?.path;
      // A runtime-keyed read of one value (`process.env[name]`) is not the object;
      // a runtime key straight under `process` or the global object
      // (`process['e' + 'nv']`) may reach `env`, so it counts as the object.
      const objectLevel =
        info !== undefined &&
        path !== undefined &&
        (path.length === 0 ||
          (path[0] === 'process' && (path.length === 1 || (!info.truncated && path.length === 2 && path[1] === 'env'))));
      const outer = climbWrappers(node).parent;
      const readFrom = outer?.type === AST_NODE_TYPES.MemberExpression && outer.object === climbWrappers(node);
      if (objectLevel && !readFrom && !(outer?.type === AST_NODE_TYPES.MemberExpression && outer.property === node)) {
        mark(node);
      }
    }
    for (const key of ctx.sourceCode.visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item !== null && typeof item === 'object' && 'type' in item) {
          visit(item as TSESTree.Node);
        }
      }
    }
  };
  visit(program);
  writtenGlobalsCache.set(program, written);
  return written;
}

/**
 * True when `raw` passes the key checks the rule doc lists under "Both sides
 * secret" (and nothing more is claimed). Every identifier read as a value
 * must be a global that is not named like the request and that this file never
 * writes (`writtenGlobals`), or
 * a `const` declared once to a plain name, never written, whose initializer
 * passes the same test. Refused: parameters (any parameter can carry caller
 * input, decorated or not), imports read as values, `let` / `var`, destructured
 * bindings, a request name anywhere (`deriveKey(req)`), a member read through
 * `.request` / `.req` or Koa's `ctx.query`, assignments and functions. With
 * `allowCalls` off (the key expression itself) a call or `new` is refused too,
 * since each evaluation can mint a fresh key; inside a `const` initializer it
 * runs once, so a call to a global or imported function is allowed when its
 * receiver (unless a module import) and arguments pass the same test
 * (`randomBytes(32)`, `crypto.randomBytes(32)`, `loadConfig()`). A function of
 * this file is not analysed and is refused. A `const` whose contents may change
 * (`contentsMayChange`) is refused too. One file only: an imported function or
 * module that hands back caller input is not seen.
 */
function isServerFixed(raw: TSESTree.Node, ctx: SecretContext, allowCalls: boolean, depth: number): boolean {
  if (depth > MAX_KEY_DEPTH) {
    return false;
  }
  const node = unwrapExpression(raw as TSESTree.Expression);
  switch (node.type) {
    case AST_NODE_TYPES.Identifier: {
      if (isRequestIdentifier(node, ctx)) {
        return false;
      }
      const variable = variableOf(node, ctx);
      // A `with` object may hold another value under the name.
      if (withMayShadow(node, variable)) {
        return false;
      }
      if (variable === null || variable.defs.length === 0) {
        const written = writtenGlobals(ctx);
        return node.name !== 'arguments' && !written.has(ALL_GLOBALS) && !written.has(node.name);
      }
      const def = variable.defs[0];
      if (
        variable.defs.length !== 1 ||
        def?.type !== 'Variable' ||
        def.parent.kind !== 'const' ||
        def.node.id.type !== AST_NODE_TYPES.Identifier ||
        def.node.init === null ||
        variable.references.some((reference) => reference.isWrite() && reference.init !== true) ||
        contentsMayChange(variable)
      ) {
        return false;
      }
      return isServerFixed(def.node.init, ctx, true, depth + 1);
    }
    case AST_NODE_TYPES.MemberExpression: {
      const { root, readsRequestMember } = memberRoot(node);
      if (readsRequestMember) {
        return false;
      }
      const globalKey = globalRootKey(node, ctx);
      if (globalKey !== undefined && (writtenGlobals(ctx).has(globalKey) || writtenGlobals(ctx).has(ALL_GLOBALS))) {
        return false;
      }
      if (node.computed && !isServerFixed(node.property, ctx, allowCalls, depth + 1)) {
        return false;
      }
      return root.type === AST_NODE_TYPES.ThisExpression
        ? false
        : isServerFixed(node.object, ctx, allowCalls, depth + 1);
    }
    case AST_NODE_TYPES.CallExpression:
    case AST_NODE_TYPES.NewExpression: {
      if (!allowCalls) {
        return false;
      }
      const callee = unwrapExpression(node.callee as TSESTree.Expression);
      if (callee.type === AST_NODE_TYPES.MemberExpression) {
        const { root, readsRequestMember } = memberRoot(callee);
        if (readsRequestMember || (root.type === AST_NODE_TYPES.Identifier && isRequestIdentifier(root, ctx))) {
          return false;
        }
        // The receiver is part of the value: `clientKey.trim()` is as fixed as
        // `clientKey`. A module import (`crypto.randomBytes`) is a receiver, not data.
        const receiver = root.type === AST_NODE_TYPES.Identifier ? variableOf(root, ctx) : null;
        const moduleReceiver = receiver?.defs[0]?.type === 'ImportBinding' && !withMayShadow(root, receiver);
        if (!moduleReceiver && !isServerFixed(callee.object, ctx, true, depth + 1)) {
          return false;
        }
      } else if (callee.type === AST_NODE_TYPES.Identifier) {
        // A global or imported function; a function of this file (or a
        // parameter, or a binding holding a function) is not analysed, so refused.
        const variable = variableOf(callee, ctx);
        if ((variable !== null && variable.defs[0]?.type !== 'ImportBinding') || withMayShadow(callee, variable)) {
          return false;
        }
      } else {
        return false;
      }
      return node.arguments.every((argument) => isServerFixed(argument, ctx, allowCalls, depth + 1));
    }
    case AST_NODE_TYPES.Literal:
      return true;
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.every((part) => isServerFixed(part, ctx, allowCalls, depth + 1));
    case AST_NODE_TYPES.BinaryExpression:
    case AST_NODE_TYPES.LogicalExpression:
      return (
        node.left.type !== AST_NODE_TYPES.PrivateIdentifier &&
        isServerFixed(node.left, ctx, allowCalls, depth + 1) &&
        isServerFixed(node.right, ctx, allowCalls, depth + 1)
      );
    case AST_NODE_TYPES.ConditionalExpression:
      return (
        isServerFixed(node.test, ctx, allowCalls, depth + 1) &&
        isServerFixed(node.consequent, ctx, allowCalls, depth + 1) &&
        isServerFixed(node.alternate, ctx, allowCalls, depth + 1)
      );
    case AST_NODE_TYPES.UnaryExpression:
      return isServerFixed(node.argument, ctx, allowCalls, depth + 1);
    case AST_NODE_TYPES.ArrayExpression:
      return node.elements.every(
        (element) => element === null || (element.type !== AST_NODE_TYPES.SpreadElement && isServerFixed(element, ctx, allowCalls, depth + 1)),
      );
    default:
      return false;
  }
}

/**
 * The identity of an HMAC key proven the same server-fixed value at both calls
 * (see `isServerFixed`), or `undefined`. A lone identifier is identified by its
 * declaration, so a shadowing name is another key; any other expression by its
 * text plus the declarations its identifiers resolve to.
 */
function keyIdentity(raw: TSESTree.Node, ctx: SecretContext): string | undefined {
  const node = unwrapExpression(raw as TSESTree.Expression);
  if (!isServerFixed(node, ctx, false, 0)) {
    return undefined;
  }
  const parts: string[] = [];
  const visit = (current: TSESTree.Node): void => {
    if (current.type === AST_NODE_TYPES.Identifier) {
      const variable = variableOf(current, ctx);
      parts.push(variable === null ? current.name : `@${variable.defs[0]?.name.range[0] ?? -1}`);
      return;
    }
    if (current.type === AST_NODE_TYPES.MemberExpression && !current.computed) {
      visit(current.object);
      return;
    }
    for (const key of ctx.sourceCode.visitorKeys[current.type] ?? []) {
      const child = (current as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item !== null && typeof item === 'object' && 'type' in item) {
          visit(item as TSESTree.Node);
        }
      }
    }
  };
  visit(node);
  return `${squash(ctx.sourceCode.getText(node))}|${parts.join(',')}`;
}

/**
 * The double-HMAC pattern: both sides are `createHmac` digests minted in the
 * same function under the same key, and that key passes every check in
 * `isServerFixed` (see `keyIdentity`). The checks are listed in the rule doc,
 * with the blind spots they leave.
 */
function isDoubleHmac(left: TSESTree.Expression, right: TSESTree.Expression, ctx: SecretContext): boolean {
  const a = hmacOrigin(left, ctx, 0);
  const b = hmacOrigin(right, ctx, 0);
  if (a === undefined || b === undefined || enclosingScope(a) !== enclosingScope(b)) {
    return false;
  }
  const [, keyA] = a.arguments;
  const [, keyB] = b.arguments;
  if (keyA === undefined || keyB === undefined) {
    return false;
  }
  const idA = keyIdentity(keyA, ctx);
  return idA !== undefined && idA === keyIdentity(keyB, ctx);
}

/** A value fixed at authoring time: there is no forged input on that side to time. */
function isStatic(raw: TSESTree.Expression): boolean {
  const node = unwrapExpression(raw);
  return (
    node.type === AST_NODE_TYPES.Literal ||
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined') ||
    (node.type === AST_NODE_TYPES.UnaryExpression && node.operator === 'void') ||
    (node.type === AST_NODE_TYPES.TemplateLiteral && node.expressions.length === 0)
  );
}

export const noTimingUnsafeCompareRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'An HMAC digest or signature must not be compared with `===` / `!==` / `==` / `!=` or `Buffer#equals`; use `crypto.timingSafeEqual`.',
      cwe: ['CWE-208'],
      owasp: ['A02:2021'],
      securitySeverity: 5.9,
    },
    schema: [optionSchema],
    messages: {
      timingUnsafeCompare:
        '`{{operator}}` on a secret (an HMAC digest, a signature or a configured secret source) stops at the first differing byte, so response timing reveals how much of a forged value is correct. Compare equal-length buffers with `crypto.timingSafeEqual(a, b)` instead.',
      timingUnsafeCompareBothSecret:
        '`{{operator}}` between two secrets (a computed digest and a stored one, or two configured sources) stops at the first differing byte, so response timing reveals how much of one matches the other. Compare equal-length buffers with `crypto.timingSafeEqual(a, b)` instead.',
    },
  },
  defaultOptions: [{ secretSources: [], bothSecret: false }],
  create(context, [options]) {
    const ctx: SecretContext = {
      sources: toVocabulary(options.secretSources ?? []),
      sourceCode: context.sourceCode,
    };

    const bothSecret = options.bothSecret === true;

    /**
     * Reports when exactly one side is a secret and the other is a runtime
     * value, and with `bothSecret` when both are secrets outside the
     * double-HMAC pattern.
     */
    const check = (
      node: TSESTree.Node,
      left: TSESTree.Expression,
      right: TSESTree.Expression,
      operator: string,
    ): void => {
      const leftSecret = isSecret(left, ctx, 0);
      const rightSecret = isSecret(right, ctx, 0);
      if (leftSecret && rightSecret) {
        if (bothSecret && !isDoubleHmac(left, right, ctx)) {
          context.report({ node, messageId: 'timingUnsafeCompareBothSecret', data: { operator } });
        }
        return;
      }
      if (!leftSecret && !rightSecret) {
        return;
      }
      if (isStatic(leftSecret ? right : left)) {
        return;
      }
      context.report({ node, messageId: 'timingUnsafeCompare', data: { operator } });
    };

    return {
      BinaryExpression(node: TSESTree.BinaryExpression): void {
        if (
          !COMPARISON_OPERATORS.has(node.operator) ||
          node.left.type === AST_NODE_TYPES.PrivateIdentifier
        ) {
          return;
        }
        check(node, node.left, node.right, node.operator);
      },

      CallExpression(node: TSESTree.CallExpression): void {
        const [other] = node.arguments;
        if (
          memberName(node.callee) !== 'equals' ||
          node.callee.type !== AST_NODE_TYPES.MemberExpression ||
          node.arguments.length !== 1 ||
          other === undefined ||
          other.type === AST_NODE_TYPES.SpreadElement ||
          node.callee.object.type === AST_NODE_TYPES.Super
        ) {
          return;
        }
        check(node, node.callee.object, other, '.equals()');
      },
    };
  },
});
