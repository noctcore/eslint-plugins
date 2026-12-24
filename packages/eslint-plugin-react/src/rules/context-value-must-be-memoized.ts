import { fileMatchesAnyGlob } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { outsideContentChecker } from '../outsideContent';

const RULE_NAME = 'context-value-must-be-memoized';

export interface ContextValueMustBeMemoizedOptions {
  readonly allowIn?: readonly string[];
}

type RuleOptions = [ContextValueMustBeMemoizedOptions];
type MessageIds = 'inlineValue';

const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/*.test.*',
  '**/*.spec.*',
  '**/__tests__/**',
  '**/test/**',
  '**/tests/**',
  '**/e2e/**',
];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowIn: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        'File-path globs where an inline value is allowed. Replaces the default list of test globs.',
    },
  },
};

/*
 * The provider-value memo guard. A context Provider whose `value` is an inline
 * object literal (`<XContext.Provider value={{...}}>`) allocates a fresh
 * reference every render, so every consumer re-renders on every parent render —
 * a hot subtree can re-render dozens of times a second for no reason. The value
 * must be a stable reference (`useMemo`/`useCallback`/`useRef`), so this rule
 * flags the inline shapes that always allocate: an object, an array, and an
 * arrow or function expression. A call is left alone, since it may return a
 * stable reference.
 *
 * The fresh value only adds renders when the subtree holds elements that were
 * created somewhere else and so would be skipped: elements built in this render
 * are new anyway. So the provider is reported only when its subtree renders
 * something passed in from outside (`{children}`, another prop as a child,
 * anything spread onto a host element). Test files are skipped by default: a
 * wrapper renders once.
 *
 * A "context provider" is matched structurally, without type information:
 *  - `<Foo.Provider ...>` / `<FooContext.Provider ...>` — a JSX member element
 *    whose property is `Provider`;
 *  - `<FooContext ...>` — a bare element whose name ends `Context` (the React 19
 *    context-as-provider form).
 * Custom wrapper components (`<FooProvider value={...}>`) are intentionally NOT
 * matched: the value they forward is memoized at their single call site, and
 * matching every `*Provider`-named element would flag unrelated library
 * providers. Any file with JSX is scanned (`.tsx`, `.jsx`, `.js`).
 */

/** Expressions that build a new reference on every render. */
const FRESH_EACH_RENDER: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ObjectExpression,
  AST_NODE_TYPES.ArrayExpression,
  AST_NODE_TYPES.ArrowFunctionExpression,
  AST_NODE_TYPES.FunctionExpression,
]);

/** True when the JSX element name denotes a React context provider. */
function isContextProviderName(name: TSESTree.JSXTagNameExpression): boolean {
  if (name.type === AST_NODE_TYPES.JSXMemberExpression) {
    return (
      name.property.type === AST_NODE_TYPES.JSXIdentifier &&
      name.property.name === 'Provider'
    );
  }
  if (name.type === AST_NODE_TYPES.JSXIdentifier) {
    return name.name.endsWith('Context');
  }
  return false;
}

export const contextValueMustBeMemoizedRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A context Provider that renders content passed in from outside must not take an inline object, array or function as `value`: a fresh reference each render re-renders every consumer. Memoize it with `useMemo` / `useCallback` and pass the stable reference.',
    },
    schema: [optionSchema],
    messages: {
      inlineValue:
        'A context Provider `value` is an inline object, array or function, so it is a fresh reference each render and re-renders every consumer. Memoize it with `useMemo` / `useCallback` (or hold it in a `useRef`) and pass the stable reference.',
    },
  },
  defaultOptions: [{ allowIn: [...DEFAULT_ALLOW_IN] }],
  create(context, [options]) {
    if (fileMatchesAnyGlob(context.filename, options.allowIn ?? DEFAULT_ALLOW_IN, context.cwd)) {
      return {};
    }

    /** Fresh values, with the provider element each one belongs to. */
    const candidates: { element: TSESTree.Node; value: TSESTree.Node }[] = [];
    const content = outsideContentChecker(context.sourceCode, isContextProviderName);

    return {
      ...content.listeners,
      JSXOpeningElement(node: TSESTree.JSXOpeningElement): void {
        if (!isContextProviderName(node.name)) {
          return;
        }
        for (const attr of node.attributes) {
          if (
            attr.type !== AST_NODE_TYPES.JSXAttribute ||
            attr.name.type !== AST_NODE_TYPES.JSXIdentifier ||
            attr.name.name !== 'value' ||
            attr.value?.type !== AST_NODE_TYPES.JSXExpressionContainer ||
            !FRESH_EACH_RENDER.has(attr.value.expression.type)
          ) {
            continue;
          }
          candidates.push({ element: node.parent, value: attr.value.expression });
        }
      },
      'Program:exit'(): void {
        for (const { element, value } of candidates) {
          if (content.renders(element)) {
            context.report({ node: value, messageId: 'inlineValue' });
          }
        }
      },
    };
  },
});
