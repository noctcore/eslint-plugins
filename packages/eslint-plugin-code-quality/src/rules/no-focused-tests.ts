import { unwrapTypeWrappers, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { createRule } from '../createRule';

const RULE_NAME = 'no-focused-tests';

type MessageIds = 'focused' | 'focusedCall' | 'removeOnly' | 'useBase';

/**
 * Test runner identifiers whose `.only` member focuses a single test/suite.
 * Stack-neutral: matches both jest and vitest.
 */
const FOCUSABLE_RUNNERS = new Set(['it', 'describe', 'test']);

/**
 * Jest/Jasmine focused-test call forms (the prefix variants of `describe`/`it`).
 * `fdescribe('x')` / `fit('x')` / `ddescribe('x')` focus a suite/test exactly
 * like `.only` but are easy to miss because they are not a member access.
 */
const FOCUSED_CALL_NAMES = new Set(['fdescribe', 'fit', 'ddescribe']);

/** Modules whose exports are a test runner's own functions. */
const RUNNER_MODULES = new Set([
  '@jest/globals',
  '@playwright/test',
  'bun:test',
  'jasmine',
  'jasmine-core',
  'mocha',
  'node:test',
  'vitest',
]);

/** Names a call can start at and hand back a runner's function: `it.skip.bind(it)`, `jasmine.x()`. */
const RUNNER_SOURCES = new Set([...FOCUSABLE_RUNNERS, ...FOCUSED_CALL_NAMES, 'globalThis', 'jasmine']);

/** True for `require('vitest')` and `await import('vitest')`, or a member or call of one of these. */
function readsFromRunner(node: TSESTree.Node): boolean {
  let current = unwrapTypeWrappers(node);
  for (;;) {
    if (current.type === AST_NODE_TYPES.AwaitExpression) {
      current = current.argument;
    } else if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = current.object;
    } else if (current.type === AST_NODE_TYPES.ImportExpression) {
      return isRunnerModule(current.source);
    } else if (current.type !== AST_NODE_TYPES.CallExpression) {
      return current.type === AST_NODE_TYPES.Identifier && RUNNER_SOURCES.has(current.name);
    } else if (current.callee.type === AST_NODE_TYPES.Identifier && current.callee.name === 'require') {
      return isRunnerModule(current.arguments[0]);
    } else {
      current = current.callee;
    }
    current = unwrapTypeWrappers(current);
  }
}

function isRunnerModule(source: TSESTree.Node | undefined): boolean {
  return source?.type === AST_NODE_TYPES.Literal && RUNNER_MODULES.has(String(source.value));
}

/**
 * True for a function written here, and for what a call or an `import()` that reads from no runner
 * hands back. A value that is only read from somewhere else (`j.fit`, `global`) can be the runner's
 * own function.
 */
function isOwnResult(node: TSESTree.Expression | null | undefined): boolean {
  if (node === null || node === undefined) {
    return false;
  }
  let value = unwrapTypeWrappers(node);
  if (value.type === AST_NODE_TYPES.AwaitExpression) {
    value = unwrapTypeWrappers(value.argument);
  }
  switch (value.type) {
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
      return true;
    case AST_NODE_TYPES.CallExpression:
    case AST_NODE_TYPES.ImportExpression:
      return !readsFromRunner(value);
    default:
      return false;
  }
}

/**
 * True when the file writes the function's body. A declaration that is only signatures is ambient,
 * and the overloads of a written function come with an implementation.
 */
function declaresFunction(variable: TSESLint.Scope.Variable | null | undefined): boolean {
  return (
    variable?.defs[0]?.type === 'FunctionName' &&
    !variable.defs.every((definition) => definition.node.type === AST_NODE_TYPES.TSDeclareFunction)
  );
}

/**
 * False for a `fit` or `fdescribe` that is some other function: one the file declares, or imports
 * from a module that is no test runner. A global, declared or not, is the runner's.
 */
function isRunnerFunction(variable: TSESLint.Scope.Variable): boolean {
  const definition = variable.defs[0];
  switch (definition?.type) {
    case undefined:
      return true;
    case 'ImportBinding':
      return (
        definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
        isRunnerModule(definition.parent.source)
      );
    case 'FunctionName':
      return !declaresFunction(variable);
    case 'Variable':
      return (
        definition.parent?.declare === true ||
        variable.references.some((reference) => reference.isWrite() && !reference.init) === true ||
        !isOwnResult(definition.node.init)
      );
    default:
      return false;
  }
}

/**
 * True for an `it`, `test` or `describe` that is the file's own function or class. A variable, an
 * import or a parameter is trusted as a runner: fixture modules, `base.extend()`, suite callbacks
 * and shared suites hand one on.
 */
function isOwnValue(name: TSESTree.Identifier, sourceCode: TSESLint.SourceCode): boolean {
  const variable = variableOf(name, sourceCode);
  return variable?.defs[0]?.type === 'ClassName' || declaresFunction(variable);
}

/**
 * Walk a non-computed MemberExpression's object chain down to its root and
 * return the leading identifier, or null. This lets `.only` be detected
 * on chained modifiers like `test.concurrent.only` / `describe.concurrent.only`
 * by resolving them back to the `test` / `describe` runner, not just direct
 * `test.only`.
 */
function rootIdentifier(node: TSESTree.Expression): TSESTree.Identifier | null {
  let current: TSESTree.Expression = node;
  while (current.type === AST_NODE_TYPES.MemberExpression && !current.computed) {
    current = current.object;
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

/**
 * True when `node` (or a member chain continuing from it, `it.only.each`) is
 * called or used as a template tag. `RuleTester.itOnly = it.only` reads the
 * value and focuses nothing.
 */
function isInvoked(node: TSESTree.MemberExpression): boolean {
  let current: TSESTree.Node = node;
  while (current.parent?.type === AST_NODE_TYPES.MemberExpression && current.parent.object === current) {
    current = current.parent;
  }
  const parent = current.parent;
  return (
    (parent?.type === AST_NODE_TYPES.CallExpression && parent.callee === current) ||
    (parent?.type === AST_NODE_TYPES.TaggedTemplateExpression && parent.tag === current)
  );
}

export const noFocusedTestsRule = createRule<[], MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban focused tests (it.only / describe.only / test.only, fdescribe / fit / ddescribe) so a focused test never silently lands in CI.',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      focused:
        'Focused test: remove `.only` from `{{runner}}.only(...)` so the whole suite runs in CI.',
      focusedCall:
        'Focused test: replace `{{name}}(...)` with `{{base}}(...)` so the whole suite runs in CI.',
      removeOnly: 'Remove `.only`.',
      useBase: 'Replace `{{name}}` with `{{base}}`.',
    },
  },
  defaultOptions: [],
  create(context) {
    /** `isRunnerFunction` reads every reference of a variable, and is asked once for every call. */
    const runners = new WeakMap<TSESLint.Scope.Variable, boolean>();

    function isRunnerName(name: TSESTree.Identifier): boolean {
      const variable = variableOf(name, context.sourceCode);
      if (variable === null) {
        return true;
      }
      let runner = runners.get(variable);
      if (runner === undefined) {
        runner = isRunnerFunction(variable);
        runners.set(variable, runner);
      }
      return runner;
    }

    return {
      MemberExpression(node: TSESTree.MemberExpression): void {
        if (node.property.type !== AST_NODE_TYPES.Identifier || node.property.name !== 'only') {
          return;
        }
        // Resolve `test.only` and chained `test.concurrent.only` alike back to
        // the root `test`/`describe`/`it` runner.
        const root = rootIdentifier(node.object);
        const runner = root?.name;
        if (
          root !== null &&
          runner !== undefined &&
          FOCUSABLE_RUNNERS.has(runner) &&
          isInvoked(node) &&
          !isOwnValue(root, context.sourceCode)
        ) {
          // A suggestion, not an autofix: `--fix` must not undo a focus mid-debug.
          const objectEnd = node.object.range[1];
          context.report({
            node: node.property,
            messageId: 'focused',
            data: { runner },
            suggest: [
              { messageId: 'removeOnly', fix: (fixer) => fixer.removeRange([objectEnd, node.property.range[1]]) },
            ],
          });
        }
      },
      CallExpression(node: TSESTree.CallExpression): void {
        // Only a bare-identifier callee (fdescribe(...)), never a member like
        // `obj.fdescribe()`, so an unrelated method named `fit` is not flagged.
        if (
          node.callee.type === AST_NODE_TYPES.Identifier &&
          FOCUSED_CALL_NAMES.has(node.callee.name) &&
          isRunnerName(node.callee)
        ) {
          const name = node.callee.name;
          const base = name.startsWith('f') ? name.slice(1) : 'describe';
          const callee = node.callee;
          context.report({
            node: callee,
            messageId: 'focusedCall',
            data: { name, base },
            suggest: [{ messageId: 'useBase', data: { name, base }, fix: (fixer) => fixer.replaceText(callee, base) }],
          });
        }
      },
    };
  },
});
