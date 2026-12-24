import { fileMatchesAnyGlob } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { declaredFunctionNames, hasEsmExport, runsAtModuleLoad } from '../utils/entryPoint';
import { isStaticMemberAccess } from '../utils/ast';
import { createRule } from '../createRule';

const RULE_NAME = 'no-process-exit';

export interface NoProcessExitOptions {
  readonly allowIn?: readonly string[];
}

type RuleOptions = [NoProcessExitOptions];
type MessageIds = 'processExit';

/*
 * `process.exit()` belongs only to bootstrap/shutdown paths and standalone
 * CLIs, never to request-scoped or renderer code where it would kill the whole
 * process mid-flight. Three things mark a legitimate exit site: a path in
 * `allowIn`, an exit that runs while the module loads, and a file that nothing
 * imports from and that starts itself. Consumers override `allowIn` (a list of
 * globs matched against the file path) to express their own boundary.
 */
const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/scripts/**',
  '**/bin/**',
  '**/cli/**',
  '**/cli.{ts,js,mjs,cjs,cts,mts}',
  '**/*.config.{ts,js,mjs,cjs,cts,mts}',
];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowIn: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
    },
  },
};

// Matches both `process.exit(...)` and `process['exit'](...)` so a computed
// callee cannot bypass the rule.
function isProcessExit(node: TSESTree.CallExpression): boolean {
  return isStaticMemberAccess(node.callee, 'process', 'exit');
}

function isProcessListener(node: TSESTree.CallExpression): boolean {
  return (
    isStaticMemberAccess(node.callee, 'process', 'on') ||
    isStaticMemberAccess(node.callee, 'process', 'once')
  );
}

function isCallOf(node: TSESTree.CallExpression, names: ReadonlySet<string>): boolean {
  return node.callee.type === AST_NODE_TYPES.Identifier && names.has(node.callee.name);
}

export const noProcessExitRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow `process.exit()` outside bootstrap/shutdown paths and standalone CLIs. Application and service code must throw or reject so the lifecycle can shut down gracefully.',
    },
    schema: [optionSchema],
    messages: {
      processExit:
        '`process.exit()` is reserved for bootstrap/shutdown and CLI entrypoints. Throw or reject and let the lifecycle handle teardown.',
    },
  },
  defaultOptions: [{ allowIn: [...DEFAULT_ALLOW_IN] }],
  create(context, [options]) {
    const allowIn = options.allowIn ?? DEFAULT_ALLOW_IN;

    if (fileMatchesAnyGlob(context.filename, allowIn, context.cwd)) {
      return {};
    }

    const program = context.sourceCode.ast;
    const declared = declaredFunctionNames(program);
    const exits: TSESTree.CallExpression[] = [];
    // A shebang, a process handler or a call of an own function, all at load.
    let startsItself = context.sourceCode.text.startsWith('#!');
    let exportsSomething = hasEsmExport(program);

    return {
      MemberExpression(node): void {
        // `module.exports`, `exports.name`: the CommonJS export forms.
        if (
          isStaticMemberAccess(node, 'module', 'exports') ||
          (node.object.type === AST_NODE_TYPES.Identifier && node.object.name === 'exports')
        ) {
          exportsSomething = true;
        }
      },
      CallExpression(node): void {
        // `Object.defineProperty(exports, ...)`, as compiled CommonJS writes it.
        if (node.arguments.some((arg) => arg.type === AST_NODE_TYPES.Identifier && arg.name === 'exports')) {
          exportsSomething = true;
        }
        if (isProcessExit(node)) {
          exits.push(node);
        }
        if (!startsItself && (isProcessListener(node) || isCallOf(node, declared))) {
          startsItself = runsAtModuleLoad(node);
        }
      },
      'Program:exit'(): void {
        if (startsItself && !exportsSomething) {
          return;
        }
        for (const node of exits) {
          if (!runsAtModuleLoad(node)) {
            context.report({ node, messageId: 'processExit' });
          }
        }
      },
    };
  },
});
