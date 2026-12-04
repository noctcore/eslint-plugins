import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import {
  constInitOf,
  matchesVocabulary,
  type SourceVocabulary,
  squash,
  toVocabulary,
  unwrapExpression,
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
 *    same function whose key the AST proves is one value the caller did not
 *    choose: the same `const` binding (resolved through scope, so a shadowing
 *    name is another key), or the same expression over settled bindings, with
 *    no call, `new` or request read in it. Under such a key the attacker cannot
 *    choose the bytes being compared; a stored digest, a digest under another
 *    or a fresh key, or a key read from the request gives no such cover.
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
        'Also report a secret compared with another secret. The double-HMAC pattern stays silent: both sides minted by `createHmac` in the same function under one key the code proves is the same value (one `const` binding, never a `let`, a shadowing name, a fresh call or a key read from the request).',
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

/** Roots that hold what the caller sent. */
const REQUEST_NAMES: ReadonlySet<string> = new Set(['req', 'request', 'body', 'query', 'params', 'headers']);
/** Members of a Koa-style `ctx` that hold what the caller sent. */
const CONTEXT_REQUEST_MEMBERS: ReadonlySet<string> = new Set(['request', 'req', 'query', 'body', 'params', 'headers']);

type Variable = TSESLint.Scope.Variable;

function variableOf(node: TSESTree.Identifier, ctx: SecretContext): Variable | null {
  return ASTUtils.findVariable(ctx.sourceCode.getScope(node), node);
}

/** True when the binding holds one value for its whole life: one definition, never written after it. */
function isSettled(variable: Variable): boolean {
  const [def] = variable.defs;
  if (variable.defs.length !== 1 || def === undefined) {
    return false;
  }
  if (def.type === 'Variable' && def.parent.kind !== 'const') {
    return false;
  }
  return variable.references.every((reference) => !reference.isWrite() || reference.init === true);
}

/**
 * True when a member read in `node` starts at the request: `req.body.key`,
 * `headers.secret`, `ctx.request.query.k`, or a handler's request parameter.
 */
function readsRequest(node: TSESTree.MemberExpression, ctx: SecretContext): boolean {
  let current: TSESTree.Expression = node;
  let child: TSESTree.MemberExpression | undefined;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    child = current;
    current = unwrapExpression(current.object);
  }
  if (current.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  if (REQUEST_NAMES.has(current.name) || handlerRole(current, ctx.sourceCode) === 'request') {
    return true;
  }
  return current.name === 'ctx' && child !== undefined && CONTEXT_REQUEST_MEMBERS.has(memberName(child) ?? '');
}

/**
 * The identity of an HMAC key the same at every use, or `undefined` when the
 * AST cannot prove that: a call or `new` (each one can mint a fresh value), an
 * assignment, a read from the request (the caller would choose the key), or a
 * binding that is a `let`, written again, or defined more than once. An
 * identifier key resolves through scope, so a shadowing name is another key.
 */
function keyIdentity(raw: TSESTree.Node, ctx: SecretContext): string | undefined {
  const node = unwrapExpression(raw as TSESTree.Expression);
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = variableOf(node, ctx);
    const def = variable?.defs[0];
    if (
      variable == null ||
      !isSettled(variable) ||
      def?.type !== 'Variable' ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init === null ||
      containsRequestRead(def.node.init, ctx) ||
      (unwrapExpression(def.node.init).type === AST_NODE_TYPES.Identifier && keyIdentity(def.node.init, ctx) === undefined)
    ) {
      return undefined;
    }
    return `@${def.node.range[0]}`;
  }
  const parts: string[] = [];
  let refused = false;
  const visit = (current: TSESTree.Node): void => {
    if (refused) {
      return;
    }
    switch (current.type) {
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression:
      case AST_NODE_TYPES.TaggedTemplateExpression:
      case AST_NODE_TYPES.AssignmentExpression:
      case AST_NODE_TYPES.UpdateExpression:
      case AST_NODE_TYPES.AwaitExpression:
      case AST_NODE_TYPES.YieldExpression:
      case AST_NODE_TYPES.ImportExpression:
        refused = true;
        return;
      case AST_NODE_TYPES.MemberExpression:
        if (readsRequest(current, ctx)) {
          refused = true;
          return;
        }
        visit(current.object);
        if (current.computed) {
          visit(current.property);
        }
        return;
      case AST_NODE_TYPES.Identifier: {
        const variable = variableOf(current, ctx);
        if (variable === null) {
          parts.push(current.name);
          return;
        }
        if (!isSettled(variable)) {
          refused = true;
          return;
        }
        parts.push(`@${variable.defs[0]?.name.range[0] ?? -1}`);
        return;
      }
      default:
        break;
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
  return refused ? undefined : `${squash(ctx.sourceCode.getText(node))}|${parts.join(',')}`;
}

/** True when any member read inside `node` starts at the request. */
function containsRequestRead(node: TSESTree.Node, ctx: SecretContext): boolean {
  let found = false;
  const visit = (current: TSESTree.Node): void => {
    if (found) {
      return;
    }
    if (current.type === AST_NODE_TYPES.MemberExpression && readsRequest(current, ctx)) {
      found = true;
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
  return found;
}

/**
 * The double-HMAC pattern: both sides are `createHmac` digests minted in the
 * same function under a key the AST proves is the same value at both calls
 * (see `keyIdentity`), and not one the caller chose. Only then are the bytes
 * compared MACs the attacker cannot steer.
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
