import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

import { createRule } from '../createRule';

const RULE_NAME = 'no-dynamic-import-of-static-specifier';

type MessageIds = 'dynamicOfStatic';

/*
 * A bundler cannot split a chunk out of a module the same file already loads
 * statically: the static import pulls it into the importing chunk, so the
 * `import()` resolves from memory and saves nothing. A comment that promises
 * lazy loading is then wrong. The rule is file-local: it compares the literal
 * specifiers of this file's static imports and re-exports with its `import()`
 * calls, and cannot see a module that another file imports statically.
 *
 * Type-only statics are erased by the compiler, so they do not count:
 * `import type`, `export type`, and an import or re-export whose specifiers
 * are all inline `type` specifiers. (Under `verbatimModuleSyntax` the last
 * one leaves a bare side-effect import behind; the rule still treats it as
 * erased.) A computed specifier (`import(name)`, a template with an
 * expression) cannot be compared and is ignored.
 */

/** The string a specifier node spells, else null for a computed one. */
function literalSpecifier(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

function importLoadsAtRuntime(node: TSESTree.ImportDeclaration): boolean {
  if (node.importKind === 'type') {
    return false;
  }
  return (
    node.specifiers.length === 0 ||
    node.specifiers.some(
      (specifier) =>
        specifier.type !== AST_NODE_TYPES.ImportSpecifier || specifier.importKind !== 'type',
    )
  );
}

function exportLoadsAtRuntime(node: TSESTree.ExportNamedDeclaration): boolean {
  if (node.exportKind === 'type') {
    return false;
  }
  return node.specifiers.length === 0 || node.specifiers.some((s) => s.exportKind !== 'type');
}

export const noDynamicImportOfStaticSpecifierRule = createRule<[], MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow `import(\'x\')` in a file that also imports or re-exports `x` statically: the static import already puts the module in the chunk, so the dynamic import splits nothing.',
    },
    schema: [],
    messages: {
      dynamicOfStatic:
        "`{{specifier}}` is also imported statically in this file, so this `import()` cannot split it into its own chunk. Drop the dynamic import, or remove the static one to load it lazily.",
    },
  },
  defaultOptions: [],
  create(context) {
    const statics = new Set<string>();
    const dynamics: { node: TSESTree.ImportExpression; specifier: string }[] = [];

    return {
      ImportDeclaration(node): void {
        if (importLoadsAtRuntime(node)) {
          statics.add(node.source.value);
        }
      },
      ExportNamedDeclaration(node): void {
        if (node.source !== null && exportLoadsAtRuntime(node)) {
          statics.add(node.source.value);
        }
      },
      ExportAllDeclaration(node): void {
        if (node.exportKind !== 'type') {
          statics.add(node.source.value);
        }
      },
      ImportExpression(node): void {
        const specifier = literalSpecifier(node.source);
        if (specifier !== null) {
          dynamics.push({ node, specifier });
        }
      },
      'Program:exit'(): void {
        for (const { node, specifier } of dynamics) {
          if (statics.has(specifier)) {
            context.report({ node, messageId: 'dynamicOfStatic', data: { specifier } });
          }
        }
      },
    };
  },
});
