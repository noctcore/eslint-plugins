import {
  fetchCalleesSchema,
  fetchCalleeText,
  findVariable,
  matchFetchCallee,
  normalizeFetchCallees,
  type FetchCalleeEntry,
} from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'require-fetch-timeout';

export interface RequireFetchTimeoutOptions {
  /**
   * Wrappers that issue an HTTP request, besides the global `fetch`: a string
   * (`'undici.request'`) or an object (`{ object: 'axios', name: 'get' }`). The
   * same list works for contracts `fetch-must-check-ok` and security
   * `no-user-controlled-fetch-url`.
   */
  readonly fetchCallees?: readonly FetchCalleeEntry[];
  /** @deprecated Use `fetchCallees`. */
  readonly callees?: readonly string[];
  readonly defaultTimeoutMs?: number;
}

type RuleOptions = [RequireFetchTimeoutOptions];
type MessageIds = 'missingTimeout' | 'addTimeout';

/*
 * A `fetch(url)` with no cancellation signal can hang forever — the default has
 * no timeout. This flags a matched call (global `fetch`, plus any wrapper named
 * in `callees`, e.g. `undici.request`, `axios`) whose options carry no `signal`
 * and no `timeout`.
 *
 * High-precision syntactic — no types, so it stays silent whenever it cannot SEE
 * the arguments:
 *   - any spread argument (`fetch(url, ...opts)`) → skipped;
 *   - the options slot is an identifier/call/member (`fetch(url, opts)`) → skipped,
 *     because that bag may already set a signal. The exception is an identifier
 *     bound by a non-exported `const` object literal with no spread, which is judged like a
 *     literal (`const init = { method: 'POST' }; fetch(url, init)`). Only the second argument
 *     of the global `fetch` is followed, and only when every other use of the binding is a
 *     plain property read (not a method call): passed to a call, aliased, exported or written means skipped;
 *   - an options object literal with a `...spread` property → skipped;
 *   - the global `fetch` called with a `Request` built in view
 *     (`fetch(new Request(...))`, or a `const` initialised that way) → skipped,
 *     because a `Request` can carry its own signal.
 * The first argument of the global `fetch` is never its options, so `fetch(url)`
 * is reported whatever `url` is. A configured wrapper's single argument may be a
 * config bag (`axios(config)`), so for wrappers only a string/template URL is
 * reported. `timeout` counts only for wrappers: it is not a `fetch` option.
 * The suggestion inserts `signal: AbortSignal.timeout(<default>)`.
 */
const DEFAULT_TIMEOUT_MS = 10000;

const FETCH_SIGNAL_KEYS: ReadonlySet<string> = new Set(['signal']);
const WRAPPER_SIGNAL_KEYS: ReadonlySet<string> = new Set(['signal', 'timeout']);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fetchCallees: fetchCalleesSchema(
      'Wrappers that issue an HTTP request, besides the global `fetch`: a string such as `undici.request`, or an object with `name` and `object`.',
    ),
    callees: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        'Deprecated alias of `fetchCallees`, kept through 1.x. When both are set, the two lists are combined.',
    },
    defaultTimeoutMs: {
      type: 'integer',
      minimum: 1,
      description: 'The timeout the suggestion inserts, in milliseconds. Default 10000.',
    },
  },
};

/** A string or template literal — a URL, never an options bag. */
function isUrlLike(node: TSESTree.Node): boolean {
  return (
    node.type === AST_NODE_TYPES.TemplateLiteral ||
    (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string')
  );
}

function isNewRequest(node: TSESTree.Node): boolean {
  return (
    node.type === AST_NODE_TYPES.NewExpression &&
    node.callee.type === AST_NODE_TYPES.Identifier &&
    node.callee.name === 'Request'
  );
}

/** `new Request(...)`, or an identifier bound by `const x = new Request(...)`. */
function isRequestObject(node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean {
  if (isNewRequest(node)) {
    return true;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = findVariable(scope, node);
  return (
    variable?.defs.some(
      (def) =>
        def.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.node.init !== null &&
        isNewRequest(def.node.init),
    ) ?? false
  );
}

/** Whether a member expression is only read: not an assignment, update, delete or destructuring target. */
function isPlainRead(member: TSESTree.MemberExpression): boolean {
  const outer: TSESTree.Node | undefined = member.parent;
  if (outer === undefined) {
    return false;
  }
  switch (outer.type) {
    case AST_NODE_TYPES.AssignmentExpression:
      return outer.left !== member;
    case AST_NODE_TYPES.UpdateExpression:
      return false;
    case AST_NODE_TYPES.CallExpression:
    case AST_NODE_TYPES.NewExpression:
      return outer.callee !== member; // a method call may mutate the object
    case AST_NODE_TYPES.UnaryExpression:
      return outer.operator !== 'delete';
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.ObjectPattern:
    case AST_NODE_TYPES.RestElement:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return false;
    case AST_NODE_TYPES.Property:
      return outer.parent?.type !== AST_NODE_TYPES.ObjectPattern;
    default:
      return true;
  }
}

/**
 * The object literal the options argument is bound to, when it is provably the
 * whole story: a non-exported `const` with an object-literal initialiser, and
 * every other reference is `argument` itself or a plain read (`init.x`,
 * `init['x']`). Any other use (passed to a call, aliased, exported, written,
 * wrapped in a TS assertion) leaves the object opaque, so the call is skipped.
 */
function resolveConstObject(
  argument: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): { readonly object: TSESTree.ObjectExpression; readonly variable: TSESLint.Scope.Variable } | null {
  const variable = findVariable(scope, argument);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    variable === null ||
    def === undefined ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.parent.kind !== 'const' ||
    def.node.parent.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration ||
    def.node.init?.type !== AST_NODE_TYPES.ObjectExpression ||
    def.node.init.properties.some((property) => property.type === AST_NODE_TYPES.SpreadElement)
  ) {
    return null;
  }
  const contained = variable.references.every((reference) => {
    if (reference.init === true || reference.identifier === argument) {
      return true;
    }
    const parent: TSESTree.Node | undefined = reference.identifier.parent;
    return (
      parent !== undefined &&
      parent.type === AST_NODE_TYPES.MemberExpression &&
      parent.object === reference.identifier &&
      isPlainRead(parent)
    );
  });
  return contained ? { object: def.node.init, variable } : null;
}

interface ObjectProbe {
  readonly satisfied: boolean; // has `signal` or `timeout`
  readonly opaque: boolean; // has a spread — cannot verify
}

function probeOptionsObject(object: TSESTree.ObjectExpression, signalKeys: ReadonlySet<string>): ObjectProbe {
  for (const property of object.properties) {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      return { satisfied: false, opaque: true };
    }
    const key = property.key;
    if (property.computed && !(key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string')) {
      return { satisfied: false, opaque: true }; // a computed key may spell `signal`
    }
    const name =
      key.type === AST_NODE_TYPES.Identifier
        ? key.name
        : key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string'
          ? key.value
          : null;
    // Only a plain `__proto__: value` entry sets the prototype (which may carry a signal);
    // the shorthand, a computed key and a method are ordinary own properties.
    if (name === '__proto__' && !property.computed && !property.shorthand && !property.method) {
      return { satisfied: false, opaque: true };
    }
    if (name !== null && signalKeys.has(name)) {
      return { satisfied: true, opaque: false };
    }
  }
  return { satisfied: false, opaque: false };
}

export const requireFetchTimeoutRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A `fetch` (or configured wrapper) call must carry a `signal`/`timeout` in its options: an unbounded request can hang forever.',
    },
    hasSuggestions: true,
    schema: [optionSchema],
    messages: {
      missingTimeout:
        '`{{callee}}` has no timeout: pass a `signal` (e.g. `AbortSignal.timeout({{ms}})`) or a `timeout` option so the request cannot hang indefinitely.',
      addTimeout: 'Add `signal: AbortSignal.timeout({{ms}})`.',
    },
  },
  defaultOptions: [{ defaultTimeoutMs: DEFAULT_TIMEOUT_MS }],
  create(context, [options]) {
    const timeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const callees = normalizeFetchCallees(['fetch', ...(options.fetchCallees ?? []), ...(options.callees ?? [])]);
    const sourceCode = context.sourceCode;

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        const spec = matchFetchCallee(node, callees, sourceCode);
        if (spec === undefined) {
          return;
        }
        const name = fetchCalleeText(spec);
        const args = node.arguments;
        // Any spread argument makes the argument list opaque — cannot verify.
        if (args.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
          return;
        }

        const isGlobalFetch = name === 'fetch';
        const signalKeys = isGlobalFetch ? FETCH_SIGNAL_KEYS : WRAPPER_SIGNAL_KEYS;
        const scope = sourceCode.getScope(node);
        const objectArgs = args.filter(
          (arg): arg is TSESTree.ObjectExpression => arg.type === AST_NODE_TYPES.ObjectExpression,
        );
        // Only the options slot of the global `fetch` follows an identifier; a configured
        // wrapper's arguments (bodies, config bags) are never resolved.
        const optionsArg = args[1];
        const resolved =
          isGlobalFetch && objectArgs.length === 0 && optionsArg?.type === AST_NODE_TYPES.Identifier
            ? resolveConstObject(optionsArg, scope)
            : null;
        if (resolved !== null && optionsArg !== undefined) {
          const probe = probeOptionsObject(resolved.object, signalKeys);
          if (probe.satisfied || probe.opaque) {
            return;
          }
          // The declaration may run once while the call runs many times (a retry or polling
          // loop, a function body), so a signal built there would be shared and expire. The
          // suggestion always builds a fresh signal at the call.
          context.report({
            node: node.callee,
            messageId: 'missingTimeout',
            data: { callee: name, ms: timeoutMs },
            suggest: [
              {
                messageId: 'addTimeout',
                data: { ms: timeoutMs },
                fix: (fixer) =>
                  fixer.replaceText(
                    optionsArg,
                    `{ ...${resolved.variable.name}, signal: AbortSignal.timeout(${timeoutMs}) }`,
                  ),
              },
            ],
          });
          return;
        }

        if (objectArgs.length > 0) {
          const probes = objectArgs.map((arg) => probeOptionsObject(arg, signalKeys));
          if (probes.some((probe) => probe.satisfied || probe.opaque)) {
            return; // already timed out, or an opaque spread we won't second-guess.
          }
          const target = objectArgs[objectArgs.length - 1];
          if (target === undefined) {
            return;
          }
          context.report({
            node: node.callee,
            messageId: 'missingTimeout',
            data: { callee: name, ms: timeoutMs },
            suggest: [
              {
                messageId: 'addTimeout',
                data: { ms: timeoutMs },
                fix: (fixer) => {
                  const insertion = `signal: AbortSignal.timeout(${timeoutMs})`;
                  const first = target.properties[0];
                  if (first === undefined) {
                    return fixer.replaceText(target, `{ ${insertion} }`);
                  }
                  return fixer.insertTextBefore(first, `${insertion}, `);
                },
              },
            ],
          });
          return;
        }

        // No options object literal. For the global `fetch`, a lone first argument
        // is the resource, never the options; only a visible `Request` may carry a
        // signal. A wrapper's identifier/call argument may itself be an options bag.
        if (args.length === 0) {
          return;
        }
        const plainlyUnbounded = isGlobalFetch
          ? args.length === 1 && args[0] !== undefined && !isRequestObject(args[0], scope)
          : args.every(isUrlLike);
        if (!plainlyUnbounded) {
          return;
        }
        const lastArg = args[args.length - 1];
        if (lastArg === undefined) {
          return;
        }
        context.report({
          node: node.callee,
          messageId: 'missingTimeout',
          data: { callee: name, ms: timeoutMs },
          suggest: [
            {
              messageId: 'addTimeout',
              data: { ms: timeoutMs },
              fix: (fixer) =>
                fixer.insertTextAfter(lastArg, `, { signal: AbortSignal.timeout(${timeoutMs}) }`),
            },
          ],
        });
      },
    };
  },
});
