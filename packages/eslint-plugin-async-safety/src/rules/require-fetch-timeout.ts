import {
  fetchCalleesSchema,
  fetchCalleeText,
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
 *     bound by a `const` object literal with no spread, which is judged like a
 *     literal (`const init = { method: 'POST' }; fetch(url, init)`), unless the
 *     object is later written through (`init.signal = ...`, `Object.assign(init, ...)`);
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
  for (let current: TSESLint.Scope.Scope | null = scope; current; current = current.upper) {
    const variable = current.set.get(node.name);
    if (variable) {
      return variable.defs.some(
        (def) =>
          def.node.type === AST_NODE_TYPES.VariableDeclarator &&
          def.node.init !== null &&
          isNewRequest(def.node.init),
      );
    }
  }
  return false;
}

function findVariable(name: string, scope: TSESLint.Scope.Scope): TSESLint.Scope.Variable | undefined {
  for (let current: TSESLint.Scope.Scope | null = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) {
      return variable;
    }
  }
  return undefined;
}

/** Whether a reference mutates the object it names (`x.a = 1`, `delete x.a`, `Object.assign(x, ...)`). */
function mutatesObject(identifier: TSESTree.Node): boolean {
  const parent: TSESTree.Node | undefined = identifier.parent;
  if (parent === undefined) {
    return false;
  }
  if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === identifier) {
    const outer: TSESTree.Node | undefined = parent.parent;
    if (outer === undefined) {
      return false;
    }
    return (
      (outer.type === AST_NODE_TYPES.AssignmentExpression && outer.left === parent) ||
      (outer.type === AST_NODE_TYPES.UpdateExpression && outer.argument === parent) ||
      (outer.type === AST_NODE_TYPES.UnaryExpression && outer.operator === 'delete' && outer.argument === parent)
    );
  }
  if (parent.type === AST_NODE_TYPES.CallExpression && parent.arguments[0] === identifier) {
    const callee = parent.callee;
    return (
      callee.type === AST_NODE_TYPES.MemberExpression &&
      callee.object.type === AST_NODE_TYPES.Identifier &&
      callee.object.name === 'Object' &&
      callee.property.type === AST_NODE_TYPES.Identifier &&
      callee.property.name === 'assign'
    );
  }
  return false;
}

/**
 * The object literal an identifier is bound to, when it is a `const` declared
 * with an object literal and never written through. Anything else (`let`, a
 * parameter, an import, a call result) is unresolvable and stays opaque.
 */
function resolveConstObject(identifier: TSESTree.Identifier, scope: TSESLint.Scope.Scope): TSESTree.ObjectExpression | null {
  const variable = findVariable(identifier.name, scope);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    variable === undefined ||
    def === undefined ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.parent.kind !== 'const' ||
    def.node.init?.type !== AST_NODE_TYPES.ObjectExpression
  ) {
    return null;
  }
  const written = variable.references.some((reference) => mutatesObject(reference.identifier));
  return written ? null : def.node.init;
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
    const name =
      key.type === AST_NODE_TYPES.Identifier
        ? key.name
        : key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string'
          ? key.value
          : null;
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
        // The first argument of the global `fetch` is the resource, never its options.
        const objectArgs = args.flatMap((arg, index): TSESTree.ObjectExpression[] => {
          if (arg.type === AST_NODE_TYPES.ObjectExpression) {
            return [arg];
          }
          if (arg.type === AST_NODE_TYPES.Identifier && (!isGlobalFetch || index > 0)) {
            const resolved = resolveConstObject(arg, scope);
            return resolved === null ? [] : [resolved];
          }
          return [];
        });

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
