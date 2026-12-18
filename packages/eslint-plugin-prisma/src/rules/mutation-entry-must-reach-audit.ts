import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';
import type ts from 'typescript';

import { createRule } from '../createRule';
import {
  type AuditGraphOptions,
  baseName,
  createAuditGraph,
  labelOf,
} from '../utils/audit-call-graph';
import {
  DEFAULT_RECEIVER_PATTERN,
  DEFAULT_TX_ROOT_NAMES,
  nameListSchema,
  nonEmptyNameListSchema,
  receiverPatternSchema,
} from '../utils/prisma-receiver';
import { loadTypescript } from '../utils/typescript';

const RULE_NAME = 'mutation-entry-must-reach-audit';

export interface MutationEntryMustReachAuditOptions {
  /** Decorators that mark a method as a mutation entry point (`@Mutation()`). */
  readonly entryDecorators?: readonly string[];
  /**
   * Entries named as the rule names them (`CleanupJob.run`), for an entry
   * point that carries no decorator.
   */
  readonly entryMethods?: readonly string[];
  /**
   * Classes whose decorator makes some of their methods entries: a queue
   * processor's `process()` under a class-level `@Processor(...)`.
   */
  readonly entryClassDecorators?: readonly EntryClassDecorator[];
  /** Report an entry whose call graph the walk cannot read to the end, instead of skipping it. */
  readonly reportOpaque?: boolean;
  /** Regular expression source (case-insensitive) an audit logger's name must match. */
  readonly auditReceiverPattern?: string;
  /** Methods on the audit logger that write an audit row. */
  readonly auditMethods?: readonly string[];
  /** Model delegates whose writes are themselves the audit row. */
  readonly auditModels?: readonly string[];
  /** Model delegates whose writes are deliberately not audited. */
  readonly unauditedModels?: readonly string[];
  /**
   * Entries never reported, as the rule names them (`AuthRouter.inviteState`):
   * for an entry whose write the walk over-approximates, such as one behind a
   * flag this entry never sets.
   */
  readonly ignoreEntries?: readonly string[];
  /** Calls deeper than this below the entry stop the walk, and the entry is not reported. */
  readonly maxDepth?: number;
  readonly receiverPattern?: string;
  readonly clientProperties?: readonly string[];
  readonly txRootNames?: readonly string[];
}

/** One `entryClassDecorators` entry: these methods of a class carrying this decorator. */
export interface EntryClassDecorator {
  readonly decorator: string;
  readonly methods: readonly string[];
}

type RuleOptions = [MutationEntryMustReachAuditOptions];
type MessageIds = 'unauditedMutation' | 'opaqueEntry';

/*
 * A mutation entry point (a method carrying one of `entryDecorators`, by
 * default a tRPC `@Mutation()`) whose call graph, resolved through the type
 * checker across files, reaches a Prisma write and reaches no audit write.
 *
 * WHY THE ENTRY AND NOT EVERY SERVICE METHOD. In a layered API the audit row
 * is written by the method that orchestrates the operation, while the helpers
 * it calls (a token service, a lockout counter, a user repository primitive)
 * write without auditing because their caller already does. A rule demanding
 * an audit in every mutating service method reports those helpers, which are
 * correct, and the rule gets disabled. The entry point is where "this
 * operation left a trail" is a property that has to hold.
 *
 * WHAT IT PROVES, AND ONLY THIS. That at least one audit write is reachable
 * from the entry. Not that it runs on every path, not that it runs after the
 * write succeeded, and not that it describes this write. It reports only when
 * it read the WHOLE reachable graph: an edge it cannot see into (an interface
 * or abstract method, a function held in a parameter, a value typed `any`) or
 * a graph deeper than `maxDepth` means the entry is not reported, because the
 * unread part might be the audit. See the rule docs for the blind spots.
 *
 * Entries are found three ways: a method decorator in `entryDecorators`, a
 * name in `entryMethods`, or a method listed for a class decorator in
 * `entryClassDecorators`. `reportOpaque` turns the silent skip of an entry it
 * cannot read to the end into a report naming the edge that stopped it.
 */
const DEFAULT_ENTRY_DECORATORS: readonly string[] = ['Mutation'];
const DEFAULT_AUDIT_RECEIVER_PATTERN = 'audit';
const DEFAULT_AUDIT_METHODS: readonly string[] = ['log'];
const DEFAULT_AUDIT_MODELS: readonly string[] = ['auditLog'];
const DEFAULT_MAX_DEPTH = 12;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    entryDecorators: nonEmptyNameListSchema,
    entryMethods: nameListSchema,
    entryClassDecorators: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['decorator', 'methods'],
        properties: {
          decorator: { type: 'string', minLength: 1 },
          methods: nonEmptyNameListSchema,
        },
      },
    },
    reportOpaque: { type: 'boolean' },
    auditReceiverPattern: { type: 'string', minLength: 1 },
    auditMethods: nonEmptyNameListSchema,
    auditModels: nameListSchema,
    unauditedModels: nameListSchema,
    ignoreEntries: nameListSchema,
    maxDepth: { type: 'integer', minimum: 1 },
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

/** The name a decorator is spelled with: `@Mutation`, `@Mutation(...)`, `@trpc.Mutation(...)`. */
function decoratorName(decorator: TSESTree.Decorator): string | null {
  const expression =
    decorator.expression.type === AST_NODE_TYPES.CallExpression
      ? decorator.expression.callee
      : decorator.expression;
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return expression.name;
  }
  if (
    expression.type === AST_NODE_TYPES.MemberExpression &&
    !expression.computed &&
    expression.property.type === AST_NODE_TYPES.Identifier
  ) {
    return expression.property.name;
  }
  return null;
}

export const mutationEntryMustReachAuditRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a mutation entry point whose type-resolved call graph reaches a Prisma write to also reach an audit write. Reports only when the whole graph was read.',
    },
    schema: [optionSchema],
    messages: {
      unauditedMutation:
        '`{{entry}}` reaches a Prisma write ({{model}}.{{method}} at {{file}}:{{line}}, via {{path}}) and no audit write anywhere in its call graph. Audit the operation, list `{{model}}` in `unauditedModels` if its writes are deliberately not audited, or list `{{entry}}` in `ignoreEntries` if this path never performs the write.',
      opaqueEntry:
        '`{{entry}}` could not be checked for an audit write: {{reason}}. Make the call graph readable to the type checker, or list `{{entry}}` in `ignoreEntries` once you have checked it by hand.',
    },
  },
  defaultOptions: [
    {
      entryDecorators: [...DEFAULT_ENTRY_DECORATORS],
      entryMethods: [],
      entryClassDecorators: [],
      reportOpaque: false,
      auditReceiverPattern: DEFAULT_AUDIT_RECEIVER_PATTERN,
      auditMethods: [...DEFAULT_AUDIT_METHODS],
      auditModels: [...DEFAULT_AUDIT_MODELS],
      unauditedModels: [],
      ignoreEntries: [],
      maxDepth: DEFAULT_MAX_DEPTH,
    },
  ],
  create(context, [options]) {
    // Throws the standard "requires type information" error when the file is
    // linted without a program: silence here would read as coverage.
    const services = ESLintUtils.getParserServices(context);
    const entryDecorators = new Set(options.entryDecorators ?? DEFAULT_ENTRY_DECORATORS);
    const graphOptions: AuditGraphOptions = {
      auditReceiverPattern: new RegExp(
        options.auditReceiverPattern ?? DEFAULT_AUDIT_RECEIVER_PATTERN,
        'iu',
      ),
      auditMethods: new Set(options.auditMethods ?? DEFAULT_AUDIT_METHODS),
      auditModels: new Set(options.auditModels ?? DEFAULT_AUDIT_MODELS),
      unauditedModels: new Set(options.unauditedModels ?? []),
      receiverPattern: new RegExp(options.receiverPattern ?? DEFAULT_RECEIVER_PATTERN, 'iu'),
      clientProperties: new Set(options.clientProperties ?? []),
      txRootNames: new Set(options.txRootNames ?? DEFAULT_TX_ROOT_NAMES),
      maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
      continuePastOpaque: options.reportOpaque ?? false,
    };
    const ignoreEntries = new Set(options.ignoreEntries ?? []);
    const entryMethods = new Set(options.entryMethods ?? []);
    const classEntries = new Map<string, Set<string>>();
    for (const { decorator, methods } of options.entryClassDecorators ?? []) {
      const known = classEntries.get(decorator) ?? new Set<string>();
      methods.forEach((method) => known.add(method));
      classEntries.set(decorator, known);
    }
    const reportOpaque = options.reportOpaque ?? false;
    const graph = createAuditGraph(services.program, graphOptions);

    /** Whether the member is an entry without asking for its label (decorators only). */
    function isDecoratedEntry(member: TSESTree.MethodDefinition | TSESTree.PropertyDefinition): boolean {
      if (member.decorators.some((decorator) => entryDecorators.has(decoratorName(decorator) ?? ''))) {
        return true;
      }
      if (classEntries.size === 0 || member.computed || member.key.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const methodName = member.key.name;
      const owner = member.parent.parent;
      return (
        (owner.type === AST_NODE_TYPES.ClassDeclaration || owner.type === AST_NODE_TYPES.ClassExpression) &&
        owner.decorators.some(
          (decorator) => classEntries.get(decoratorName(decorator) ?? '')?.has(methodName) === true,
        )
      );
    }

    function check(
      member: TSESTree.MethodDefinition | TSESTree.PropertyDefinition,
      fn: TSESTree.Node,
    ): void {
      const decorated = isDecoratedEntry(member);
      if (!decorated && entryMethods.size === 0) {
        return;
      }
      const tsNode = services.esTreeNodeToTSNodeMap.get(fn);
      if (!loadTypescript().isFunctionLike(tsNode) || !('body' in tsNode) || tsNode.body === undefined) {
        return;
      }
      const entry = tsNode as ts.FunctionLikeDeclaration;
      const label = labelOf(entry);
      if ((!decorated && !entryMethods.has(label)) || ignoreEntries.has(label)) {
        return;
      }
      const verdict = graph.verdictFor(entry);
      if (verdict.kind === 'opaque' && reportOpaque) {
        context.report({
          node: member.key,
          messageId: 'opaqueEntry',
          data: { entry: label, reason: verdict.reason },
        });
        return;
      }
      if (verdict.kind !== 'unaudited') {
        return;
      }
      context.report({
        node: member.key,
        messageId: 'unauditedMutation',
        data: {
          entry: verdict.path[0] ?? '?',
          model: verdict.write.model,
          method: verdict.write.method,
          file: baseName(verdict.write.fileName),
          line: String(verdict.write.line),
          path: verdict.path.join(' -> '),
        },
      });
    }

    return {
      MethodDefinition(node): void {
        // The MethodDefinition itself maps to the ts.MethodDeclaration.
        if (node.kind === 'method') {
          check(node, node);
        }
      },
      PropertyDefinition(node): void {
        if (
          node.value !== null &&
          (node.value.type === AST_NODE_TYPES.ArrowFunctionExpression ||
            node.value.type === AST_NODE_TYPES.FunctionExpression)
        ) {
          check(node, node.value);
        }
      },
    };
  },
});
