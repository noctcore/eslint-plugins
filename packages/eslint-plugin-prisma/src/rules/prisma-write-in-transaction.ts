import path from 'node:path';

import { fileMatchesAnyGlob, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { PRISMA_WRITE_METHODS } from '../utils/prisma-methods';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverLooksLikePrisma,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { createTransactionClients } from '../utils/transaction-client';
import { createWritePaths } from '../utils/write-paths';

const RULE_NAME = 'prisma-write-in-transaction';

export interface PrismaWriteInTransactionOptions
  extends Pick<ReceiverOptions, 'receiverPattern' | 'clientProperties' | 'txRootNames'> {
  /** The Nth non-transactional write on one path through a function is reported. Minimum 2. */
  readonly thresholdWrites?: number;
  /** Project helpers that open a transaction and hand the client to their callback. */
  readonly transactionFunctions?: readonly string[];
  /** Globs of files whose writes need no transaction. Default: test code. */
  readonly allowIn?: readonly string[];
}

type RuleOptions = [PrismaWriteInTransactionOptions];
type MessageIds = 'multiWriteNotTransactional';

/*
 * Two or more Prisma writes on one path through a function/method body that are
 * NOT in a transaction risk a partial-failure split-brain: the first write
 * commits, the second throws, and the row set is left half-written. The Nth such
 * write (default N = 2) is reported, once per function.
 *
 * A write lexically inside a call that opens a transaction is not counted. A
 * write on a parameter that holds a transaction client (a typed one, one named
 * `tx`, the callback's of a transaction helper) is counted but cannot be
 * reported alone: a path is reported only when it also writes through the root
 * client, which commits on its own (`createTransactionClients`). Writes on paths
 * that cannot both run are not added up (`createWritePaths`).
 *
 * A call counts as a Prisma write when its method is a Prisma write method and
 * its receiver chain looks like a Prisma client (`receiverLooksLikePrisma`):
 * a name matching `receiverPattern`, a `clientProperties` member such as a
 * repository base class's `this.client`, or a `txRootNames` root such as `tx`.
 */
const DEFAULT_THRESHOLD = 2;

const WRITE_METHODS: ReadonlySet<string> = new Set(PRISMA_WRITE_METHODS);

// Test code seeds and clears data with several writes, and a failed run is
// thrown away, so it is exempt unless `allowIn` says otherwise.
const DEFAULT_ALLOW_IN: readonly string[] = [
  '**/*.{spec,test,e2e-spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/{test,tests,testing}/**',
];

/** The identifier a receiver chain starts at, or null for `this.x` and the like. */
function rootIdentifier(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = node;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    current = current.object;
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    thresholdWrites: { type: 'integer', minimum: 2 },
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
    transactionFunctions: nameListSchema,
    allowIn: { type: 'array', items: { type: 'string' }, uniqueItems: true },
  },
};

export const prismaWriteInTransactionRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow two or more Prisma writes on one path through a function/method body that are not in a transaction. A partial failure between writes leaves half-written state.',
    },
    schema: [optionSchema],
    messages: {
      multiWriteNotTransactional:
        'Two or more Prisma writes in this function run outside a transaction. Wrap them in $transaction(...) so a partial failure cannot leave half-written state.',
    },
  },
  defaultOptions: [{ thresholdWrites: DEFAULT_THRESHOLD }],
  create(context, [options]) {
    const allowIn = resolveAllowIn(options, [], DEFAULT_ALLOW_IN);
    // The default folder globs look only below the working directory: a checkout
    // inside a folder named `test` is not test code.
    const filename =
      options.allowIn === undefined
        ? path.relative(context.cwd, context.filename)
        : context.filename;
    if (fileMatchesAnyGlob(filename, allowIn, context.cwd)) {
      return {};
    }

    const receivers = resolveReceiverOptions(options);
    const transactions = createTransactionClients(
      context.sourceCode,
      receivers,
      new Set(options.transactionFunctions),
    );
    const paths = createWritePaths(options.thresholdWrites ?? DEFAULT_THRESHOLD);

    /*
     * A write CallExpression has a non-computed MemberExpression callee whose
     * property is one of the Prisma write methods, and whose receiver chain
     * looks like a Prisma client. Its receiver, or null for any other call.
     */
    function writeReceiver(node: TSESTree.CallExpression): TSESTree.Expression | null {
      const callee = node.callee;
      return callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        WRITE_METHODS.has(callee.property.name) &&
        receiverLooksLikePrisma(callee.object, receivers)
        ? callee.object
        : null;
    }

    /** False for a receiver that starts at a transaction client parameter. */
    function isRootClient(receiver: TSESTree.Expression): boolean {
      const root = rootIdentifier(receiver);
      return root === null || !transactions.isClientParameter(root);
    }

    // The open calls that start a transaction: everything under one is atomic.
    const open = new Set<TSESTree.CallExpression>();

    return {
      ...paths.listeners,
      CallExpression(node: TSESTree.CallExpression): void {
        if (transactions.opensTransaction(node)) {
          open.add(node);
          return;
        }
        const receiver = open.size === 0 ? writeReceiver(node) : null;
        if (receiver !== null && paths.record(node, isRootClient(receiver))) {
          context.report({ node, messageId: 'multiWriteNotTransactional' });
        }
      },
      'CallExpression:exit'(node: TSESTree.CallExpression): void {
        open.delete(node);
      },
    };
  },
});
