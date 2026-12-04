import { unwrapTypeWrappers } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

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
 * checked, through renamed imports, namespace imports and `require()`, resolved by scope so a
 * shadowing parameter or local class of that name is not.
 */

function isUndefined(node: TSESTree.Node): boolean {
  const inner = unwrapTypeWrappers(node);
  return inner.type === AST_NODE_TYPES.Identifier && inner.name === 'undefined';
}

/** Modules that export TanStack's `QueryClient`: any `@tanstack/*query*` package, and `react-query`. */
const QUERY_MODULE = /^(?:@tanstack\/[\w.-]*query[\w.-]*|react-query)$/;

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
    /** Binding positions of `QueryClient` and of namespaces, as `start:end` of the declaring identifier. */
    const clients = new Set<string>();
    const namespaces = new Set<string>();

    const position = (node: TSESTree.Node): string => `${node.range[0]}:${node.range[1]}`;

    /** True when `identifier` resolves, through scope, to a binding recorded in `bindings`. */
    function resolvesTo(identifier: TSESTree.Identifier, bindings: ReadonlySet<string>): boolean {
      for (
        let scope: TSESLint.Scope.Scope | null = context.sourceCode.getScope(identifier);
        scope !== null;
        scope = scope.upper
      ) {
        const variable = scope.set.get(identifier.name);
        if (variable !== undefined) {
          return variable.identifiers.some((id) => bindings.has(position(id)));
        }
      }
      return false;
    }

    function isQueryClient(callee: TSESTree.Node): boolean {
      if (callee.type === AST_NODE_TYPES.Identifier) {
        return resolvesTo(callee, clients);
      }
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        callee.property.name === 'QueryClient' &&
        resolvesTo(callee.object, namespaces)
      );
    }

    /** The module a `require('...')` call names, or null. */
    function requiredModule(init: TSESTree.Node | null): string | null {
      const call = init === null ? null : unwrapTypeWrappers(init);
      const [argument] = call?.type === AST_NODE_TYPES.CallExpression ? call.arguments : [];
      return call?.type === AST_NODE_TYPES.CallExpression &&
        call.callee.type === AST_NODE_TYPES.Identifier &&
        call.callee.name === 'require' &&
        argument?.type === AST_NODE_TYPES.Literal &&
        typeof argument.value === 'string'
        ? argument.value
        : null;
    }

    return {
      ImportDeclaration(node): void {
        if (!QUERY_MODULE.test(String(node.source.value))) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            namespaces.add(position(specifier.local));
          } else if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.imported.type === AST_NODE_TYPES.Identifier &&
            specifier.imported.name === 'QueryClient'
          ) {
            clients.add(position(specifier.local));
          }
        }
      },
      VariableDeclarator(node): void {
        const module = requiredModule(node.init);
        if (module === null || !QUERY_MODULE.test(module)) {
          return;
        }
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          namespaces.add(position(node.id));
        } else if (node.id.type === AST_NODE_TYPES.ObjectPattern) {
          for (const property of node.id.properties) {
            if (
              property.type === AST_NODE_TYPES.Property &&
              !property.computed &&
              property.key.type === AST_NODE_TYPES.Identifier &&
              property.key.name === 'QueryClient' &&
              property.value.type === AST_NODE_TYPES.Identifier
            ) {
              clients.add(position(property.value));
            }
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
