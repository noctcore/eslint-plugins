import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'zustand-require-selector';

export interface ZustandRequireSelectorOptions {
  readonly storeHookPattern?: string;
  readonly allowHooks?: readonly string[];
}

type RuleOptions = [ZustandRequireSelectorOptions];
type MessageIds = 'missingSelector';

/*
 * A zustand hook called with no selector returns the whole store and re-renders the
 * component on every change to any field. `const { theme, setTheme } = useUIStore()`
 * looks harmless, and stays harmless until the store grows a field that changes on a
 * timer. Passing a selector (`useUIStore((s) => s.theme)`, or `useShallow` for several
 * fields) subscribes to what the component reads.
 *
 * A store hook is recognised two ways. A name bound to `create(...)` or
 * `create<T>()(...)` imported from `zustand` (or `createWithEqualityFn` from
 * `zustand/traditional`) in the same file; and any name matching `storeHookPattern`,
 * for stores imported from another file. The default pattern needs a word between
 * `use` and `Store`, so react-redux's `useStore()` is not matched.
 * `useStore.getState()` and `.subscribe` are member calls, not hook calls.
 */
const DEFAULT_PATTERN = '^use[A-Z]\\w*Store$';

const FACTORIES: Readonly<Record<string, readonly string[]>> = {
  zustand: ['create'],
  'zustand/traditional': ['createWithEqualityFn'],
};

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    storeHookPattern: {
      type: 'string',
      description:
        'Regular expression for the names of store hooks created in other files. Default `^use[A-Z]\\w*Store$`.',
    },
    allowHooks: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description: 'Store hooks where subscribing to the whole store is intended, such as a tiny store.',
    },
  },
};

/** The factory call at the root of `create(...)` or `create<T>()(...)`. */
function factoryCallee(init: TSESTree.Node): TSESTree.Node | null {
  if (init.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  return init.callee.type === AST_NODE_TYPES.CallExpression ? init.callee.callee : init.callee;
}

export const zustandRequireSelectorRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a zustand store hook to be called with a selector: with none it returns the whole store and re-renders on every change to any field.',
    },
    schema: [optionSchema],
    messages: {
      missingSelector:
        '`{{name}}()` has no selector, so the component re-renders on every change to any field of the store. Pass a selector, such as `{{name}}((s) => s.field)`, or `useShallow` for several fields.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const pattern = new RegExp(options.storeHookPattern ?? DEFAULT_PATTERN);
    const allowed = new Set(options.allowHooks ?? []);
    const factories = new Set<string>();
    const stores = new Set<string>();
    const bare: { node: TSESTree.CallExpression; name: string }[] = [];

    return {
      ImportDeclaration(node): void {
        const names = FACTORIES[String(node.source.value)];
        if (names === undefined) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.imported.type === AST_NODE_TYPES.Identifier &&
            names.includes(specifier.imported.name)
          ) {
            factories.add(specifier.local.name);
          } else if (
            specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier &&
            node.source.value === 'zustand'
          ) {
            factories.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node): void {
        if (node.id.type !== AST_NODE_TYPES.Identifier || node.init === null) {
          return;
        }
        const callee = factoryCallee(node.init);
        if (callee?.type === AST_NODE_TYPES.Identifier && factories.has(callee.name)) {
          stores.add(node.id.name);
        }
      },
      CallExpression(node): void {
        if (node.arguments.length === 0 && node.callee.type === AST_NODE_TYPES.Identifier) {
          bare.push({ node, name: node.callee.name });
        }
      },
      'Program:exit'(): void {
        for (const { node, name } of bare) {
          if (!allowed.has(name) && (stores.has(name) || pattern.test(name))) {
            context.report({ node, messageId: 'missingSelector', data: { name } });
          }
        }
      },
    };
  },
});
