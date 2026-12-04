import { unwrapTypeWrappers } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'zustand-require-selector';

export interface ZustandRequireSelectorOptions {
  readonly storeHookPattern?: string;
  readonly allowHooks?: readonly string[];
  readonly storeModules?: readonly string[];
}

type RuleOptions = [ZustandRequireSelectorOptions];
type MessageIds = 'missingSelector' | 'missingVanillaSelector' | 'invalidPattern';

/*
 * A zustand hook called with no selector returns the whole store and re-renders the
 * component on every change to any field. `const { theme, setTheme } = useUIStore()`
 * looks harmless, and stays harmless until the store grows a field that changes on a
 * timer. Passing a selector (`useUIStore((s) => s.theme)`, or `useShallow` for several
 * fields) subscribes to what the component reads.
 *
 * A store hook is recognised two ways. A name bound to `create(...)` or
 * `create<T>()(...)` from `zustand` (or `zustand/react`, or `createWithEqualityFn` from
 * `zustand/traditional`) in the same file, resolved through scope so a shadowing
 * parameter is not the store; and a name matching `storeHookPattern`, for stores
 * imported from another file. The pattern is a name heuristic, so a name the file binds to
 * anything else (a local function, `useStore.withTypes()`) or imports from a package
 * specifier other than zustand (`@ariakit/react`, `react-redux`, `mobx-react`) is skipped;
 * `./`, `../`, `@/`, `~/` and `#` imports still match by name, and `storeModules` lists the
 * package-looking specifiers (base-URL paths, scoped aliases, workspace packages) to match too. The default pattern needs a word between `use` and
 * `Store`, so a bare `useStore()` is not matched. The vanilla form `useStore(store)` from
 * zustand is reported too, as is `useStoreWithEqualityFn(api)` from `zustand/traditional`. `useStore.getState()` and `.subscribe` are member calls.
 */
const DEFAULT_PATTERN = '^use[A-Z]\\w*Store$';

const FACTORIES: Readonly<Record<string, readonly string[]>> = {
  zustand: ['create'],
  'zustand/react': ['create'],
  'zustand/traditional': ['createWithEqualityFn'],
};

/** The hook that takes a vanilla store as its first argument, per module. */
const VANILLA_HOOKS: Readonly<Record<string, string>> = {
  zustand: 'useStore',
  'zustand/react': 'useStore',
  'zustand/traditional': 'useStoreWithEqualityFn',
};

/** A package specifier (`pkg`, `@scope/pkg`, `pkg/sub`), as opposed to a relative path or an alias such as `@/x`. */
const BARE_SPECIFIER = /^(?:@[a-z0-9][\w.-]*\/[\w.-]+|[a-z0-9][\w.-]*)(?:\/.*)?$/i;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    storeHookPattern: {
      type: 'string',
      description:
        'Regular expression for the names of store hooks created in other files. Default `^use[A-Z]\\w*Store$`.',
    },
    storeModules: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        'Module specifiers, and their subpaths, whose hooks are matched by `storeHookPattern` although they look like packages (a base-URL path such as `stores/ui`, a scoped alias such as `@app/stores`, a workspace package such as `@acme/store`). Relative, `@/`, `~/` and `#` imports always match.',
    },
    allowHooks: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description: 'Store hooks where subscribing to the whole store is intended, such as a tiny store.',
    },
  },
};

interface ZustandImports {
  /** Local names of `create` and `createWithEqualityFn`. */
  readonly factories: Set<string>;
  /** Local names of the vanilla `useStore` hook. */
  readonly vanillaHooks: Set<string>;
  /** Local names of namespace imports of zustand modules, with the module they came from. */
  readonly namespaces: Map<string, string>;
}

function collectImports(program: TSESTree.Program): ZustandImports {
  const found: ZustandImports = {
    factories: new Set(),
    vanillaHooks: new Set(),
    namespaces: new Map(),
  };
  for (const statement of program.body) {
    if (statement.type !== AST_NODE_TYPES.ImportDeclaration) {
      continue;
    }
    const source = String(statement.source.value);
    const names = FACTORIES[source];
    if (names === undefined) {
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
        found.namespaces.set(specifier.local.name, source);
      } else if (specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
        if (source === 'zustand') {
          found.factories.add(specifier.local.name);
        }
      } else if (specifier.imported.type === AST_NODE_TYPES.Identifier) {
        if (names.includes(specifier.imported.name)) {
          found.factories.add(specifier.local.name);
        } else if (specifier.imported.name === VANILLA_HOOKS[source]) {
          found.vanillaHooks.add(specifier.local.name);
        }
      }
    }
  }
  return found;
}

/** The callee of the factory call at the root of `create(...)` or `create<T>()(...)`. */
function factoryCallee(init: TSESTree.Node): TSESTree.Node | null {
  const call = unwrapTypeWrappers(init);
  if (call.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  return call.callee.type === AST_NODE_TYPES.CallExpression ? call.callee.callee : call.callee;
}

function isFactoryCall(init: TSESTree.Node, imports: ZustandImports): boolean {
  const callee = factoryCallee(init);
  if (callee === null) {
    return false;
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return imports.factories.has(callee.name);
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    const source = imports.namespaces.get(callee.object.name);
    return source !== undefined && (FACTORIES[source] ?? []).includes(callee.property.name);
  }
  return false;
}

function findVariable(scope: TSESLint.Scope.Scope, name: string): TSESLint.Scope.Variable | null {
  for (let current: TSESLint.Scope.Scope | null = scope; current !== null; current = current.upper) {
    const variable = current.set.get(name);
    if (variable !== undefined) {
      return variable;
    }
  }
  return null;
}

/** No selector: no first argument, or an explicit `undefined`. */
function lacksArgument(argument: TSESTree.CallExpressionArgument | undefined): boolean {
  return argument === undefined || (argument.type === AST_NODE_TYPES.Identifier && argument.name === 'undefined');
}

type Kind = 'store' | 'vanilla' | 'other';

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
      missingVanillaSelector:
        '`{{name}}(store)` has no selector, so the component re-renders on every change to any field of the store. Pass a selector as the second argument.',
      invalidPattern:
        '`storeHookPattern` is not a valid regular expression: {{pattern}}. The rule checks nothing until it is fixed.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const source = options.storeHookPattern ?? DEFAULT_PATTERN;
    let pattern: RegExp;
    try {
      pattern = new RegExp(source);
    } catch {
      return {
        Program(node): void {
          context.report({ node, messageId: 'invalidPattern', data: { pattern: source } });
        },
      };
    }
    const allowed = new Set(options.allowHooks ?? []);
    const storeModules = options.storeModules ?? [];
    /** A listed specifier, or a subpath of one (`@acme/store` covers `@acme/store/ui`). */
    const listedModule = (module: string): boolean =>
      storeModules.some((listed) => module === listed || module.startsWith(`${listed}/`));
    let imports: ZustandImports = { factories: new Set(), vanillaHooks: new Set(), namespaces: new Map() };

    /** What a hook name resolves to at the call: a zustand store, the vanilla hook, or something else. */
    function classify(callee: TSESTree.Identifier, scope: TSESLint.Scope.Scope): Kind {
      const variable = findVariable(scope, callee.name);
      const definition = variable?.defs[0];
      if (variable === null || definition === undefined) {
        return pattern.test(callee.name) ? 'store' : 'other';
      }
      if (definition.type === 'ImportBinding') {
        const declaration = definition.parent;
        const module = declaration?.type === AST_NODE_TYPES.ImportDeclaration ? String(declaration.source.value) : '';
        if (imports.vanillaHooks.has(callee.name)) {
          return 'vanilla';
        }
        if (BARE_SPECIFIER.test(module) && !listedModule(module)) {
          return 'other';
        }
        return pattern.test(callee.name) ? 'store' : 'other';
      }
      const init = definition.type === 'Variable' ? definition.node.init : null;
      return init !== null && isFactoryCall(init, imports) ? 'store' : 'other';
    }

    /** `z.useStore` through a namespace import of a zustand module: the text to show, or null. */
    function vanillaMember(callee: TSESTree.Node): string | null {
      if (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        callee.property.type === AST_NODE_TYPES.Identifier
      ) {
        const module = imports.namespaces.get(callee.object.name);
        return module !== undefined && VANILLA_HOOKS[module] === callee.property.name
          ? `${callee.object.name}.${callee.property.name}`
          : null;
      }
      return null;
    }

    return {
      Program(node): void {
        imports = collectImports(node);
      },
      CallExpression(node): void {
        const { callee } = node;
        const member = vanillaMember(callee);
        if (member !== null) {
          if (lacksArgument(node.arguments[1])) {
            context.report({ node, messageId: 'missingVanillaSelector', data: { name: member } });
          }
          return;
        }
        if (callee.type !== AST_NODE_TYPES.Identifier || allowed.has(callee.name)) {
          return;
        }
        const kind = classify(callee, context.sourceCode.getScope(node));
        if (kind === 'vanilla' && lacksArgument(node.arguments[1])) {
          context.report({ node, messageId: 'missingVanillaSelector', data: { name: callee.name } });
        } else if (kind === 'store' && lacksArgument(node.arguments[0])) {
          context.report({ node, messageId: 'missingSelector', data: { name: callee.name } });
        }
      },
    };
  },
});
