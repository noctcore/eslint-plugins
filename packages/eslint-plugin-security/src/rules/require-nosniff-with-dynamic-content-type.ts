import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { calleeText, constInitOf, provenConstInitOf, rootShadowedByWith, squash, unwrapExpression } from '../utils';
import { handlerRole } from '../value-flow';
import { DEFAULT_REPLY_OBJECTS, DEFAULT_RESPONSE_OBJECTS } from './no-unescaped-html-response';

const RULE_NAME = 'require-nosniff-with-dynamic-content-type';

export interface RequireNosniffWithDynamicContentTypeOptions {
  /**
   * Receivers that are a response (Express, Node, Fastify). A handler
   * parameter in the response position, or annotated or decorated as one,
   * counts whatever its name. Replaces the defaults.
   */
  readonly responseObjects?: readonly string[];
  /**
   * Functions that set `X-Content-Type-Options: nosniff` on the response, as
   * callee paths (`applySecurityHeaders`, `headers.noSniff`): a call to one in
   * the same function counts as the header. Default: none.
   */
  readonly helpers?: readonly string[];
}

type RuleOptions = [RequireNosniffWithDynamicContentTypeOptions];
type MessageIds = 'missingNosniff';

type SourceCode = Readonly<TSESLint.SourceCode>;
type FunctionLike = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | TSESTree.FunctionDeclaration;

/*
 * A content type taken from runtime data (an upload's stored MIME, a file
 * extension, a query parameter) is only half a promise: without
 * `X-Content-Type-Options: nosniff` a browser may sniff the body and render an
 * "image" or "PDF" that holds markup as HTML, on your origin. Setting the type
 * from data and leaving sniffing on is how stored uploads become stored XSS.
 *
 * Reported: a response's content type set from a value that is not fixed at
 * authoring time, through `setHeader` / `set` / `header` with a
 * `Content-Type` name (or an object with that key), `writeHead(status,
 * { 'Content-Type': ... })`, `type(...)` or `contentType(...)`, when the same
 * function never sets `X-Content-Type-Options: nosniff` on the same response
 * (any of those forms, any case, before or after; a header name may sit in a
 * `const`) and calls none of the configured `helpers`. A header object passed
 * to `writeHead` or `set` by variable is not read.
 *
 * A response is a receiver named in `responseObjects` (`res`, `response`,
 * `reply`), or a handler parameter in the response position, as
 * `no-unescaped-html-response` recognises it. Response-returning calls on the
 * way are peeled: `res.status(200).type(mime)` is on `res`, and a `const`
 * alias (`const r = res`) is the same response. Koa's `ctx.set(...)` counts
 * once `ctx` is listed in `responseObjects`; `ctx.type = value` assignments are
 * not read.
 *
 * Left alone: string literals, a `const` that holds one, templates and `+`
 * built only from those, and a conditional between two of them; headers other than `Content-Type`; and
 * nosniff set by middleware for the whole app (helmet), which the rule cannot
 * see: a project that does that should leave the rule off.
 */

/** Response methods that return the response. */
const CHAINABLE: ReadonlySet<string> = new Set([
  'status',
  'code',
  'type',
  'set',
  'header',
  'headers',
  'append',
  'cookie',
  'clearCookie',
  'vary',
  'contentType',
]);
const HEADER_SETTERS: ReadonlySet<string> = new Set(['setHeader', 'set', 'header', 'headers', 'append']);
const TYPE_SETTERS: ReadonlySet<string> = new Set(['type', 'contentType']);
const CONTENT_TYPE = 'content-type';
const NOSNIFF_HEADER = 'x-content-type-options';
const MAX_DEPTH = 8;

const stringArray = (description: string): JSONSchema4 => ({
  type: 'array',
  items: { type: 'string' },
  uniqueItems: true,
  description,
});

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    responseObjects: stringArray(
      'Receivers that are a response. A handler parameter in the response position, or annotated or decorated as one, counts whatever its name. Replaces the defaults (`res`, `response`, `reply`).',
    ),
    helpers: stringArray(
      'Functions that set `X-Content-Type-Options: nosniff` on the response, as callee paths (`applySecurityHeaders`, `headers.noSniff`; a leading `this.` is ignored): a call to one in the same function counts as the header.',
    ),
  },
};

function propertyName(node: TSESTree.Node): string | undefined {
  if (node.type !== AST_NODE_TYPES.MemberExpression) {
    return undefined;
  }
  if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier) {
    return node.property.name;
  }
  return node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === 'string'
    ? node.property.value
    : undefined;
}

function isFunction(node: TSESTree.Node): node is FunctionLike {
  return (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionDeclaration
  );
}

function enclosingFunction(node: TSESTree.Node): FunctionLike | TSESTree.Program | undefined {
  for (let current = node.parent; current != null; current = current.parent) {
    if (isFunction(current) || current.type === AST_NODE_TYPES.Program) {
      return current;
    }
  }
  return undefined;
}

/** A string fixed at authoring time: a literal, a `const` of one, a template or `+` of such parts, or a choice of two. */
function isStaticString(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): boolean {
  if (depth > MAX_DEPTH || raw.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const node = unwrapExpression(raw as TSESTree.Expression);
  switch (node.type) {
    case AST_NODE_TYPES.Literal:
      return typeof node.value === 'string';
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.every((part) => isStaticString(part, sourceCode, depth + 1));
    case AST_NODE_TYPES.BinaryExpression:
      return (
        node.operator === '+' &&
        isStaticString(node.left, sourceCode, depth + 1) &&
        isStaticString(node.right, sourceCode, depth + 1)
      );
    case AST_NODE_TYPES.Identifier: {
      const init = provenConstInitOf(node, sourceCode);
      return init !== undefined && isStaticString(init, sourceCode, depth + 1);
    }
    case AST_NODE_TYPES.ConditionalExpression:
      return isStaticString(node.consequent, sourceCode, depth + 1) && isStaticString(node.alternate, sourceCode, depth + 1);
    default:
      return false;
  }
}

/** The static text of a header name or value, lower-cased; `undefined` when it is not static. */
function staticText(node: TSESTree.Node | undefined): string | undefined {
  if (node === undefined) {
    return undefined;
  }
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value.toLowerCase();
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral && node.expressions.length === 0) {
    return (node.quasis[0]?.value.cooked ?? '').toLowerCase();
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name.toLowerCase();
  }
  return undefined;
}

/** The value of `name` in a header object literal, or `undefined`. */
function headerValue(object: TSESTree.Node | undefined, name: string): TSESTree.Node | undefined {
  if (object?.type !== AST_NODE_TYPES.ObjectExpression) {
    return undefined;
  }
  for (const property of object.properties) {
    if (property.type !== AST_NODE_TYPES.Property || (property.computed && property.key.type !== AST_NODE_TYPES.Literal)) {
      continue;
    }
    if (staticText(property.key) === name) {
      return property.value;
    }
  }
  return undefined;
}

/** True when `value` sets nosniff: the literal `nosniff`, or a runtime value the rule takes on trust. */
function isNosniffValue(value: TSESTree.Node | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const node = unwrapExpression(value as TSESTree.Expression);
  if (node.type === AST_NODE_TYPES.Literal || (node.type === AST_NODE_TYPES.TemplateLiteral && node.expressions.length === 0)) {
    return staticText(node)?.trim() === 'nosniff';
  }
  return true;
}

/** The receiver with response-returning calls peeled: `res.status(200)` gives `res`. */
function rootReceiver(node: TSESTree.Node): TSESTree.Node {
  let current = unwrapExpression(node as TSESTree.Expression);
  while (current.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(current.callee as TSESTree.Expression);
    if (callee.type !== AST_NODE_TYPES.MemberExpression || !CHAINABLE.has(propertyName(callee) ?? '')) {
      break;
    }
    current = unwrapExpression(callee.object);
  }
  return current;
}

export const requireNosniffWithDynamicContentTypeRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A response whose `Content-Type` comes from runtime data must also send `X-Content-Type-Options: nosniff`, or a browser may sniff the body as HTML.',
      cwe: ['CWE-430'],
      owasp: ['A05:2021'],
      securitySeverity: 6.1,
    },
    schema: [optionSchema],
    messages: {
      missingNosniff:
        'This response takes its `Content-Type` from a runtime value but never sends `X-Content-Type-Options: nosniff`, so a browser may sniff the body and render it as HTML (stored XSS through an upload). Set `res.setHeader(\'X-Content-Type-Options\', \'nosniff\')` in the same function, or name your header helper in `helpers`.',
    },
  },
  defaultOptions: [{ responseObjects: [...DEFAULT_RESPONSE_OBJECTS, ...DEFAULT_REPLY_OBJECTS], helpers: [] }],
  create(context, [options]) {
    const { sourceCode } = context;
    const responseObjects = new Set(
      (options.responseObjects ?? [...DEFAULT_RESPONSE_OBJECTS, ...DEFAULT_REPLY_OBJECTS]).map(squash),
    );
    const helpers = (options.helpers ?? []).map((entry) => squash(entry).replace(/^this\./u, ''));

    /** The response a receiver is on, by its root's text, or `undefined` when it is not a response. */
    const responseRoot = (receiver: TSESTree.Node, proof = false): string | undefined => {
      let root = rootReceiver(receiver);
      // `const r = res`: an alias is the same response.
      for (let hops = 0; root.type === AST_NODE_TYPES.Identifier && hops < MAX_DEPTH; hops += 1) {
        const init = proof ? provenConstInitOf(root, sourceCode) : constInitOf(root, sourceCode);
        const target = init === undefined ? undefined : rootReceiver(init);
        if (target === undefined || (target.type !== AST_NODE_TYPES.Identifier && target.type !== AST_NODE_TYPES.MemberExpression)) {
          break;
        }
        root = target;
      }
      // With `proof`, for a call that sets nosniff, a response read a `with`
      // object may hide (`r`, or `ctx` in `ctx.res`) is not known to be it.
      if (proof && rootShadowedByWith(root, sourceCode)) {
        return undefined;
      }
      if (root.type === AST_NODE_TYPES.Identifier) {
        return responseObjects.has(root.name) || handlerRole(root, sourceCode) === 'response' ? root.name : undefined;
      }
      if (root.type !== AST_NODE_TYPES.MemberExpression) {
        return undefined;
      }
      const text = squash(sourceCode.getText(root));
      return responseObjects.has(text) ? text : undefined;
    };

    /**
     * A header name argument: a static string, or a `const` in this file that
     * holds one. Lower-cased. With `proof`, for a header that makes the call
     * safe, a `const` read a `with` object may hide does not count.
     */
    const headerName = (raw: TSESTree.Node | undefined, proof: boolean, depth = 0): string | undefined => {
      if (raw === undefined || depth > MAX_DEPTH || raw.type === AST_NODE_TYPES.SpreadElement) {
        return undefined;
      }
      const node = unwrapExpression(raw as TSESTree.Expression);
      if (node.type === AST_NODE_TYPES.Identifier) {
        const init = proof ? provenConstInitOf(node, sourceCode) : constInitOf(node, sourceCode);
        return init === undefined ? undefined : headerName(init, proof, depth + 1);
      }
      return node.type === AST_NODE_TYPES.Literal || node.type === AST_NODE_TYPES.TemplateLiteral
        ? staticText(node)
        : undefined;
    };

    /** True when the call sets the content type from a runtime value. */
    const setsDynamicType = (node: TSESTree.CallExpression, method: string): boolean => {
      const [first, second] = node.arguments;
      if (first === undefined) {
        return false;
      }
      if (TYPE_SETTERS.has(method)) {
        return !isStaticString(first, sourceCode);
      }
      if (HEADER_SETTERS.has(method)) {
        if (first.type === AST_NODE_TYPES.ObjectExpression) {
          const value = headerValue(first, CONTENT_TYPE);
          return value !== undefined && !isStaticString(value, sourceCode);
        }
        return (
          headerName(first, false) === CONTENT_TYPE &&
          second !== undefined &&
          !isStaticString(second, sourceCode)
        );
      }
      if (method === 'writeHead') {
        const value = headerValue(node.arguments.at(-1), CONTENT_TYPE);
        return value !== undefined && !isStaticString(value, sourceCode);
      }
      return false;
    };

    /** True when the call sets nosniff on the response `root`, or is a configured helper. */
    const setsNosniff = (node: TSESTree.CallExpression, root: string): boolean => {
      const path = calleeText(node.callee, { allowThis: true });
      if (path !== null) {
        const text = path.replace(/^this\./u, '');
        // A helper a `with` object may hide is not known to be the configured one.
        if (
          helpers.some((helper) => text === helper || text.endsWith(`.${helper}`)) &&
          !rootShadowedByWith(node.callee, sourceCode)
        ) {
          return true;
        }
      }
      const callee = unwrapExpression(node.callee as TSESTree.Expression);
      const method = propertyName(callee);
      if (callee.type !== AST_NODE_TYPES.MemberExpression || method === undefined || responseRoot(callee.object, true) !== root) {
        return false;
      }
      const [first, second] = node.arguments;
      if (HEADER_SETTERS.has(method)) {
        if (first?.type === AST_NODE_TYPES.ObjectExpression) {
          return isNosniffValue(headerValue(first, NOSNIFF_HEADER));
        }
        return headerName(first, true) === NOSNIFF_HEADER && isNosniffValue(second);
      }
      return method === 'writeHead' && isNosniffValue(headerValue(node.arguments.at(-1), NOSNIFF_HEADER));
    };

    /** Whether the function (not its nested functions) sets nosniff on `root` anywhere. */
    const nosniffCache = new Map<TSESTree.Node, Map<string, boolean>>();
    const functionSetsNosniff = (scope: FunctionLike | TSESTree.Program, root: string): boolean => {
      const byRoot = nosniffCache.get(scope) ?? new Map<string, boolean>();
      nosniffCache.set(scope, byRoot);
      const cached = byRoot.get(root);
      if (cached !== undefined) {
        return cached;
      }
      let found = false;
      const visit = (node: TSESTree.Node): void => {
        if (found || (node !== scope && isFunction(node))) {
          return;
        }
        if (node.type === AST_NODE_TYPES.CallExpression && setsNosniff(node, root)) {
          found = true;
          return;
        }
        for (const key of sourceCode.visitorKeys[node.type] ?? []) {
          const child = (node as unknown as Record<string, unknown>)[key];
          for (const item of Array.isArray(child) ? child : [child]) {
            if (item !== null && typeof item === 'object' && 'type' in item) {
              visit(item as TSESTree.Node);
            }
          }
        }
      };
      visit(scope);
      byRoot.set(root, found);
      return found;
    };

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        const callee = unwrapExpression(node.callee as TSESTree.Expression);
        const method = propertyName(callee);
        if (callee.type !== AST_NODE_TYPES.MemberExpression || method === undefined) {
          return;
        }
        if (!setsDynamicType(node, method)) {
          return;
        }
        const root = responseRoot(callee.object);
        const scope = enclosingFunction(node);
        if (root === undefined || scope === undefined || functionSetsNosniff(scope, root)) {
          return;
        }
        context.report({ node, messageId: 'missingNosniff' });
      },
    };
  },
});
