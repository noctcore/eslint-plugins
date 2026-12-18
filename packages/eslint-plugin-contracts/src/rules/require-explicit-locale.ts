import { fileMatchesAnyGlob, findVariable, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'require-explicit-locale';

export interface RequireExplicitLocaleOptions {
  /** Globs of files the rule skips. Replaces the default list (tests and stories). */
  readonly allowIn?: readonly string[];
}

type RuleOptions = [RequireExplicitLocaleOptions];
type MessageIds = 'toLocaleWithoutLocale' | 'intlWithoutLocale' | 'localeCompareWithoutLocale';

/*
 * A locale-sensitive call with no locale takes the RUNTIME's default: the
 * browser's UI language on the web, the container's on a server (often `en-US`,
 * or none at all in an image without ICU data). So "10/2/2026", "1,234.5" or a
 * list sorted with a letter after Z depends on where the code happened to run.
 *
 * `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString`, the `Intl`
 * constructors that take a locale, and `localeCompare` must name their locale.
 * A sort of machine keys (ids, codes, ISO timestamps) wants no locale at all:
 * compare the code points (`a < b ? -1 : a > b ? 1 : 0`) instead.
 *
 * A literal `undefined` or `void 0` in the locale slot is the same default
 * spelled out, so it is reported too. `Intl.X(...).resolvedOptions()` is
 * left alone: it asks for the runtime default on purpose. `Intl` must be the
 * global (also as `globalThis.Intl` or `const { X } = Intl`), not a local binding.
 * Anything else in the slot (a constant, a variable, a string) counts as a decision someone made. A spread in the argument list is
 * opaque and never reported. `Intl.Locale` (which requires a tag) and the
 * `Intl` helper functions are not policed.
 */
const TO_LOCALE_METHODS: ReadonlySet<string> = new Set([
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
]);

const INTL_CONSTRUCTORS: ReadonlySet<string> = new Set([
  'Collator',
  'DateTimeFormat',
  'DisplayNames',
  'ListFormat',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Segmenter',
]);

// Tests and stories sort and format fixtures; the rule is about what ships.
const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/*.stories.{ts,tsx,js,jsx}',
  '**/__tests__/**',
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
        'Globs of files the rule skips. Replaces the default list of test, spec and story files.',
    },
  },
};

/** The name of a non-computed member access (`a.b` gives `b`), else null. */
function memberName(callee: TSESTree.Expression): string | null {
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed) {
    return null;
  }
  return callee.property.type === AST_NODE_TYPES.Identifier ? callee.property.name : null;
}

/** Whether an identifier with the given name is the global one, not a local binding. */
function isGlobalName(node: TSESTree.Node, name: string, scope: TSESLint.Scope.Scope): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier || node.name !== name) {
    return false;
  }
  const variable = findVariable(scope, node);
  return variable === null || variable.defs.length === 0;
}

/** `Intl` or `globalThis.Intl`, where `Intl` is the global. */
function isIntlNamespace(node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean {
  if (isGlobalName(node, 'Intl', scope)) {
    return true;
  }
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    isGlobalName(node.object, 'globalThis', scope) &&
    node.property.type === AST_NODE_TYPES.Identifier &&
    node.property.name === 'Intl'
  );
}

/** The constructor name bound by `const { NumberFormat } = Intl`, for the identifier `NumberFormat`. */
function destructuredIntlName(node: TSESTree.Identifier, scope: TSESLint.Scope.Scope): string | null {
  const variable = findVariable(scope, node);
  const def = variable?.defs[0];
  if (
    variable === null ||
    def === undefined ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.node.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    def.node.init === null ||
    !isIntlNamespace(def.node.init, variable.scope)
  ) {
    return null;
  }
  for (const property of def.node.id.properties) {
    if (
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      property.value === def.name
    ) {
      return property.key.name;
    }
  }
  return null;
}

/** `X` for an `Intl.X` callee (also `globalThis.Intl.X` and a destructured `X`), as in `new Intl.X()`. */
function intlConstructorName(callee: TSESTree.Expression, scope: TSESLint.Scope.Scope): string | null {
  let name: string | null = null;
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    isIntlNamespace(callee.object, scope)
  ) {
    name = callee.property.name;
  } else if (callee.type === AST_NODE_TYPES.Identifier) {
    name = destructuredIntlName(callee, scope);
  }
  return name !== null && INTL_CONSTRUCTORS.has(name) ? name : null;
}

/** Whether the locale argument at `index` is missing, a literal `undefined` or `void 0`; a spread is opaque. */
function localeMissing(args: readonly TSESTree.CallExpressionArgument[], index: number): boolean {
  if (args.slice(0, index + 1).some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
    return false;
  }
  const arg = args[index];
  if (arg === undefined) {
    return true;
  }
  return (
    (arg.type === AST_NODE_TYPES.Identifier && arg.name === 'undefined') ||
    (arg.type === AST_NODE_TYPES.UnaryExpression && arg.operator === 'void')
  );
}

/** `Intl.DateTimeFormat().resolvedOptions()` reads the runtime default on purpose. */
function isResolvedOptionsReceiver(node: TSESTree.Node): boolean {
  const parent: TSESTree.Node | undefined = node.parent;
  return (
    parent !== undefined &&
    parent.type === AST_NODE_TYPES.MemberExpression &&
    parent.object === node &&
    !parent.computed &&
    parent.property.type === AST_NODE_TYPES.Identifier &&
    parent.property.name === 'resolvedOptions'
  );
}

export const requireExplicitLocaleRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a locale argument on `toLocale*String`, `Intl` constructors and `localeCompare`, so formatting and sorting do not follow the runtime default.',
    },
    schema: [optionSchema],
    messages: {
      toLocaleWithoutLocale:
        '`{{method}}()` without a locale formats in the runtime default. Pass the locale explicitly, or use a shared formatter.',
      intlWithoutLocale:
        '`Intl.{{name}}` without a locale follows the runtime default. Pass the locale explicitly.',
      localeCompareWithoutLocale:
        '`localeCompare` without a locale sorts by the runtime default. Pass the locale for human text, or compare code points for machine keys.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const allowIn = resolveAllowIn(options, [], DEFAULT_ALLOW_IN);
    if (fileMatchesAnyGlob(context.filename, allowIn, context.cwd)) {
      return {};
    }

    const checkIntl = (node: TSESTree.CallExpression | TSESTree.NewExpression): void => {
      const name = intlConstructorName(node.callee, context.sourceCode.getScope(node));
      if (name === null || !localeMissing(node.arguments, 0) || isResolvedOptionsReceiver(node)) {
        return;
      }
      context.report({ node, messageId: 'intlWithoutLocale', data: { name } });
    };

    return {
      NewExpression: checkIntl,
      CallExpression(node): void {
        checkIntl(node);
        const method = memberName(node.callee);
        if (method === null) {
          return;
        }
        if (TO_LOCALE_METHODS.has(method) && localeMissing(node.arguments, 0)) {
          context.report({ node, messageId: 'toLocaleWithoutLocale', data: { method } });
        } else if (method === 'localeCompare' && localeMissing(node.arguments, 1)) {
          context.report({ node, messageId: 'localeCompareWithoutLocale' });
        }
      },
    };
  },
});
