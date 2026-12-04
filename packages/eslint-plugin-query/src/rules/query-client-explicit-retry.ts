import { unwrapTypeWrappers } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

import { createRule } from '../createRule';

const RULE_NAME = 'query-client-explicit-retry';

type MessageIds = 'missingRetry';

/*
 * TanStack Query retries a failed query 3 times with exponential backoff unless told
 * otherwise. That hides a real outage behind several seconds of spinner, multiplies the
 * load on a struggling backend, and retries errors that can never succeed (a 401, a 404,
 * a validation failure). The default is a decision somebody should make on purpose, so
 * the rule asks for `defaultOptions.queries.retry` to be written down, as `false`, a
 * number or a predicate.
 *
 * `mutations.retry` defaults to 0, so leaving it out is already the safe choice and the
 * rule does not ask for it. A config the rule cannot read (an identifier, a call, a
 * spread, a computed key) is not claimed, and `undefined` (as the config or as one of the
 * keys) counts as absent. Only a `QueryClient` imported from a TanStack Query package is
 * checked, renamed imports and namespace imports included; a local class of that name is not.
 */

function isUndefined(node: TSESTree.Node): boolean {
  const inner = unwrapTypeWrappers(node);
  return inner.type === AST_NODE_TYPES.Identifier && inner.name === 'undefined';
}

/** Modules that export TanStack's `QueryClient`, under any of its framework adapters. */
const QUERY_MODULE = /^(?:@tanstack\/(?:[a-z]+-query|query-core)|react-query)$/;

/** The value of a statically named property, `undefined` when absent, `null` when unreadable. */
function propertyValue(
  object: TSESTree.ObjectExpression,
  name: string,
): TSESTree.Node | undefined | null {
  let found: TSESTree.Node | undefined;
  for (const property of object.properties) {
    if (property.type !== AST_NODE_TYPES.Property) {
      return null;
    }
    const key =
      property.key.type === AST_NODE_TYPES.Identifier && !property.computed
        ? property.key.name
        : property.key.type === AST_NODE_TYPES.Literal
          ? String(property.key.value)
          : null;
    if (key === null) {
      return null;
    }
    if (key === name) {
      found = property.value;
    }
  }
  return found !== undefined && isUndefined(found) ? undefined : found;
}

function asObject(node: TSESTree.Node): TSESTree.ObjectExpression | null {
  const unwrapped = unwrapTypeWrappers(node);
  return unwrapped.type === AST_NODE_TYPES.ObjectExpression ? unwrapped : null;
}

/** True when the config is readable and `defaultOptions.queries.retry` is not in it. */
function lacksRetry(config: TSESTree.Node): boolean {
  const root = asObject(config);
  if (root === null) {
    return false;
  }
  let current: TSESTree.ObjectExpression = root;
  for (const name of ['defaultOptions', 'queries', 'retry']) {
    const value = propertyValue(current, name);
    if (value === null) {
      return false;
    }
    if (value === undefined) {
      return true;
    }
    if (name === 'retry') {
      return false;
    }
    const next = asObject(value);
    if (next === null) {
      return false;
    }
    current = next;
  }
  return false;
}

export const queryClientExplicitRetryRule = createRule<[], MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require `new QueryClient()` to set `defaultOptions.queries.retry` explicitly: the default of 3 retries with backoff hides outages and multiplies load.',
    },
    schema: [],
    messages: {
      missingRetry:
        '`QueryClient` does not set `defaultOptions.queries.retry`, so every failed query is retried 3 times with backoff, which hides outages and multiplies load. Set it to `false`, a number or a predicate.',
    },
  },
  defaultOptions: [],
  create(context) {
    const clients = new Set<string>();
    const namespaces = new Set<string>();

    function isQueryClient(callee: TSESTree.Node): boolean {
      if (callee.type === AST_NODE_TYPES.Identifier) {
        return clients.has(callee.name);
      }
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        namespaces.has(callee.object.name) &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        callee.property.name === 'QueryClient'
      );
    }

    return {
      ImportDeclaration(node): void {
        if (!QUERY_MODULE.test(String(node.source.value))) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            namespaces.add(specifier.local.name);
          } else if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.imported.type === AST_NODE_TYPES.Identifier &&
            specifier.imported.name === 'QueryClient'
          ) {
            clients.add(specifier.local.name);
          }
        }
      },
      NewExpression(node): void {
        if (!isQueryClient(node.callee)) {
          return;
        }
        const [config] = node.arguments;
        if (config === undefined || isUndefined(config) || lacksRetry(config)) {
          context.report({ node, messageId: 'missingRetry' });
        }
      },
    };
  },
});
