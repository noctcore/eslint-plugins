import { calleeName, findVariable, unwrapTypeWrappers } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import { PRISMA_WRITE_METHODS } from '../utils/prisma-methods';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { resolveObjectLiteral } from '../utils/prisma-where';
import {
  bodyNodesInOrder,
  isRawSqlLock,
  isTransactionCallbackOf,
  receiversForCallback,
} from '../utils/transaction-body';

const RULE_NAME = 'read-before-lock-in-transaction';

export interface ReadBeforeLockInTransactionOptions extends ReceiverOptions {
  /** Functions or methods whose call takes the lock the transaction serialises on. */
  readonly lockFunctions?: readonly string[];
  /** Project helpers that read one row and return it (a repository's `findById`). */
  readonly readFunctions?: readonly string[];
  /** Project helpers that write (a repository's `update`). */
  readonly writeFunctions?: readonly string[];
  /** Helpers that open an interactive transaction and pass the client to their callback. */
  readonly transactionFunctions?: readonly string[];
  /** Regular expression source a guard function's name matches (`assertInStock`). */
  readonly guardPattern?: string;
  /** Fields that never change once the row exists, so reading them is not a decision. */
  readonly keyFields?: readonly string[];
  /** Optimistic-lock fields: a write that pins one fails on a changed row. */
  readonly versionFields?: readonly string[];
}

type RuleOptions = [ReadBeforeLockInTransactionOptions];
type MessageIds = 'readBeforeLock';

/*
 * At READ COMMITTED, a row read inside a transaction is a snapshot of the last
 * commit, not a claim on the row. Two transactions that each read the row,
 * decide something from its fields and write, both commit: a lost update when
 * the write carries the read value forward, write skew when the decision was
 * an invariant over two columns that each transaction changed one of. The fix
 * is to take the lock the code serialises on BEFORE the read (or to re-read
 * under it), or to pin a version or the observed value in the write's `where`
 * so a changed row makes the write miss.
 *
 * Inside one interactive transaction callback, the rule reports a row read
 * (`findUnique`, `findFirst` and their `OrThrow` forms on a Prisma delegate, or
 * a configured `readFunctions` helper) when:
 *
 *   - no lock comes before it in the callback: a call to a `lockFunctions`
 *     entry, or raw SQL that locks (`FOR UPDATE`, `FOR SHARE`,
 *     `pg_advisory_xact_lock`), written inline or held in a local; a helper
 *     that is in both `readFunctions` and `lockFunctions` is a locked read;
 *   - a field of the row, not a `keyFields` entry, reaches a later write (a
 *     delegate write or a `writeFunctions` helper) or a guard (a call matching
 *     `guardPattern`, or an `if` with a branch that throws), directly or
 *     through a local declared from it;
 *   - and no write after it pins a `versionFields` entry, or a field of the
 *     row, in its where.
 *
 * Conservative by construction: a read whose row is only tested for existence
 * or only used for its key, a computed member (`row[key]`), a read inside a
 * nested callback, and a write through a helper the options do not name are
 * all left alone.
 *
 * Near-linear by construction: the callback is indexed once (writes, guards,
 * declarators, where values), each use of a variable walks its own ancestors
 * once, and what a variable reaches is memoised, so a chain of locals each
 * declared from the last is read once, not once per read.
 */
const DEFAULT_GUARD_PATTERN = '^assert';
const DEFAULT_KEY_FIELDS: readonly string[] = ['id'];
const DEFAULT_VERSION_FIELDS: readonly string[] = ['version'];

/** Prisma reads that return one row. */
const ROW_READ_METHODS: ReadonlySet<string> = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
]);
const WRITE_METHODS: ReadonlySet<string> = new Set(PRISMA_WRITE_METHODS);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    lockFunctions: nameListSchema,
    readFunctions: nameListSchema,
    writeFunctions: nameListSchema,
    transactionFunctions: nameListSchema,
    guardPattern: { type: 'string', minLength: 1 },
    keyFields: nameListSchema,
    versionFields: nameListSchema,
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

type Callback = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression;
type Variable = TSESLint.Scope.Variable;

/** One row read the rule follows. */
interface RowRead {
  readonly call: TSESTree.CallExpression;
  readonly declarator: TSESTree.VariableDeclarator;
  /** The model read, or null for a helper read. */
  readonly model: string | null;
}

/** A write in the callback, as the protection check reads it. */
interface WriteCall {
  readonly call: TSESTree.CallExpression;
  /** The model written, or null for a helper write. */
  readonly model: string | null;
}

/** The first place a value reaches, or null. */
interface Sink {
  readonly node: TSESTree.Node;
  readonly label: string;
}

/** What the uses of a value reach: the first sink, and the models of writes whose where pins it. */
interface Reach {
  sink: Sink | null;
  readonly casModels: Set<string>;
}

/** Everything the rule needs about one callback, built in one pass. */
interface CallbackIndex {
  readonly fn: Callback;
  readonly writes: ReadonlyMap<TSESTree.CallExpression, WriteCall>;
  readonly guardCalls: ReadonlySet<TSESTree.CallExpression>;
  readonly throwingIfs: ReadonlySet<TSESTree.IfStatement>;
  readonly declarators: ReadonlySet<TSESTree.VariableDeclarator>;
  /** A where-property value (not a key or version field) of a write, and that write's model. */
  readonly whereValues: ReadonlyMap<TSESTree.Node, string>;
  /** Start of the last write per model whose where pins a version field ('' for any model). */
  readonly lastVersionWrite: ReadonlyMap<string, number>;
}

/** The read's first argument unwrapped from `await` and type wrappers, if it is a call. */
function awaitedCall(node: TSESTree.Expression | null): TSESTree.CallExpression | null {
  if (node === null) {
    return null;
  }
  let current = unwrapTypeWrappers(node);
  if (current.type === AST_NODE_TYPES.AwaitExpression) {
    current = unwrapTypeWrappers(current.argument);
  }
  return current.type === AST_NODE_TYPES.CallExpression ? current : null;
}

function keyName(
  property: TSESTree.ObjectLiteralElement | TSESTree.ObjectPattern['properties'][number],
): string | null {
  if (property.type !== AST_NODE_TYPES.Property || property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string'
    ? property.key.value
    : null;
}

/** The `where` object literal of a write's first argument, when it is written out. */
function whereOf(
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): TSESTree.ObjectExpression | null {
  const first = call.arguments[0];
  if (first === undefined) {
    return null;
  }
  const args = resolveObjectLiteral(first, scope);
  const where = args?.properties.find((property) => keyName(property) === 'where');
  return where === undefined || where.type !== AST_NODE_TYPES.Property
    ? null
    : resolveObjectLiteral(where.value, scope);
}

/** True when the branch throws at its top level, outside any function nested in it. */
function branchThrows(branch: TSESTree.Statement | null): boolean {
  if (branch === null) {
    return false;
  }
  if (branch.type === AST_NODE_TYPES.ThrowStatement) {
    return true;
  }
  return (
    branch.type === AST_NODE_TYPES.BlockStatement &&
    branch.body.some((statement) => statement.type === AST_NODE_TYPES.ThrowStatement)
  );
}

function compileGuardPattern(source: string): RegExp {
  try {
    return new RegExp(source, 'u');
  } catch (error) {
    throw new Error(
      `noctcore-prisma/${RULE_NAME}: \`guardPattern\` ${JSON.stringify(source)} is not a valid regular expression (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error },
    );
  }
}

export const readBeforeLockInTransactionRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a row read inside a Prisma interactive transaction whose fields reach a later write or guard to come after the configured lock, or the write to pin a version or the observed value.',
      requiresOptions: true,
    },
    schema: [optionSchema],
    messages: {
      readBeforeLock:
        '`{{name}}` is read before any lock in this transaction, and its fields reach {{sink}} on line {{line}}. A concurrent writer can change the row in between: take the lock before this read (or re-read the row under it), or pin a version or the observed value in the write\'s where.',
    },
  },
  defaultOptions: [
    {
      lockFunctions: [],
      readFunctions: [],
      writeFunctions: [],
      transactionFunctions: [],
      guardPattern: DEFAULT_GUARD_PATTERN,
      keyFields: [...DEFAULT_KEY_FIELDS],
      versionFields: [...DEFAULT_VERSION_FIELDS],
    },
  ],
  create(context, [options]) {
    const guardPattern = compileGuardPattern(options.guardPattern ?? DEFAULT_GUARD_PATTERN);
    const lockFunctions = new Set(options.lockFunctions ?? []);
    const readFunctions = new Set(options.readFunctions ?? []);
    const writeFunctions = new Set(options.writeFunctions ?? []);
    const wrappers = new Set(options.transactionFunctions ?? []);
    const keyFields = new Set(options.keyFields ?? DEFAULT_KEY_FIELDS);
    const versionFields = new Set(options.versionFields ?? DEFAULT_VERSION_FIELDS);
    const receivers = resolveReceiverOptions(options);
    const sourceCode = context.sourceCode;
    const text = (node: TSESTree.Node): string => sourceCode.getText(node);

    /** The initializer of the const an identifier names (`lockSql` in `tx.$queryRaw(lockSql)`). */
    const initializerOf = (identifier: TSESTree.Identifier): TSESTree.Node | null => {
      const variable = findVariable(sourceCode.getScope(identifier), identifier);
      const def = variable?.defs[0];
      return variable !== null &&
        variable !== undefined &&
        variable.defs.length === 1 &&
        def !== undefined &&
        def.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        def.parent.kind === 'const' &&
        def.node.init !== null
        ? def.node.init
        : null;
    };

    function indexCallback(fn: Callback): {
      index: CallbackIndex;
      reads: RowRead[];
      firstLock: number;
    } {
      const roots = receiversForCallback(fn, receivers);
      const scope = sourceCode.getScope(fn);
      const writes = new Map<TSESTree.CallExpression, WriteCall>();
      const guardCalls = new Set<TSESTree.CallExpression>();
      const throwingIfs = new Set<TSESTree.IfStatement>();
      const declarators = new Set<TSESTree.VariableDeclarator>();
      const whereValues = new Map<TSESTree.Node, string>();
      const lastVersionWrite = new Map<string, number>();
      const reads: RowRead[] = [];
      let firstLock = Number.POSITIVE_INFINITY;

      for (const node of bodyNodesInOrder(fn, sourceCode.visitorKeys)) {
        if (node.type === AST_NODE_TYPES.VariableDeclarator) {
          declarators.add(node);
          const call = awaitedCall(node.init);
          if (call !== null) {
            const delegate = matchDelegateCall(call, ROW_READ_METHODS, roots);
            if (delegate !== null) {
              reads.push({ call, declarator: node, model: delegate.model });
            } else if (readFunctions.has(calleeName(call.callee) ?? '')) {
              reads.push({ call, declarator: node, model: null });
            }
          }
        } else if (node.type === AST_NODE_TYPES.IfStatement) {
          if (branchThrows(node.consequent) || branchThrows(node.alternate ?? null)) {
            throwingIfs.add(node);
          }
        } else if (
          node.type === AST_NODE_TYPES.CallExpression ||
          node.type === AST_NODE_TYPES.TaggedTemplateExpression
        ) {
          if (isRawSqlLock(node, text, initializerOf)) {
            firstLock = Math.min(firstLock, node.range[0]);
            continue;
          }
          if (node.type !== AST_NODE_TYPES.CallExpression) {
            continue;
          }
          const name = calleeName(node.callee) ?? '';
          if (lockFunctions.has(name)) {
            firstLock = Math.min(firstLock, node.range[0]);
            continue;
          }
          const delegate = matchDelegateCall(node, WRITE_METHODS, roots);
          if (delegate !== null) {
            writes.set(node, { call: node, model: delegate.model });
            indexWhere(node, delegate.model, scope, whereValues, lastVersionWrite);
          } else if (writeFunctions.has(name)) {
            writes.set(node, { call: node, model: null });
          } else if (guardPattern.test(name)) {
            guardCalls.add(node);
          }
        }
      }
      return {
        index: { fn, writes, guardCalls, throwingIfs, declarators, whereValues, lastVersionWrite },
        reads,
        firstLock,
      };
    }

    function indexWhere(
      call: TSESTree.CallExpression,
      model: string,
      scope: TSESLint.Scope.Scope,
      whereValues: Map<TSESTree.Node, string>,
      lastVersionWrite: Map<string, number>,
    ): void {
      const where = whereOf(call, scope);
      if (where === null) {
        return;
      }
      for (const property of where.properties) {
        const key = keyName(property);
        if (key === null || property.type !== AST_NODE_TYPES.Property) {
          continue;
        }
        if (versionFields.has(key)) {
          lastVersionWrite.set(model, call.range[0]);
          lastVersionWrite.set('', call.range[0]);
        } else if (!keyFields.has(key)) {
          whereValues.set(property.value, model);
        }
      }
    }

    function checkCallback(fn: Callback): void {
      const { index, reads, firstLock } = indexCallback(fn);
      if (reads.length === 0) {
        return;
      }
      /** What each variable declared from a field reaches, memoised; null while being computed. */
      const reachOf = new Map<Variable, Reach | null>();

      /** Fold what one use of a value reaches into `reach`, walking its ancestors once. */
      const classifyUse = (identifier: TSESTree.Node, reach: Reach): void => {
        let child: TSESTree.Node = identifier;
        for (
          let parent: TSESTree.Node | undefined = identifier.parent;
          parent != null && child !== index.fn;
          child = parent, parent = parent.parent
        ) {
          let sink: Sink | null = null;
          if (parent.type === AST_NODE_TYPES.IfStatement && parent.test === child) {
            if (index.throwingIfs.has(parent)) {
              sink = { node: parent, label: 'a throwing `if`' };
            }
          } else if (
            parent.type === AST_NODE_TYPES.CallExpression &&
            parent.callee !== child &&
            (index.writes.has(parent) || index.guardCalls.has(parent))
          ) {
            sink = { node: parent, label: `\`${text(parent.callee)}(...)\`` };
          } else if (
            parent.type === AST_NODE_TYPES.VariableDeclarator &&
            parent.init === child &&
            index.declarators.has(parent)
          ) {
            for (const variable of sourceCode.getDeclaredVariables(parent)) {
              merge(reach, reachOfVariable(variable));
            }
          } else if (parent.type === AST_NODE_TYPES.Property && parent.value === child) {
            const model = index.whereValues.get(child);
            if (model !== undefined) {
              reach.casModels.add(model);
            }
          }
          if (sink !== null && (reach.sink === null || sink.node.range[0] < reach.sink.node.range[0])) {
            reach.sink = sink;
          }
        }
      };

      const merge = (into: Reach, from: Reach | null): void => {
        if (from === null) {
          return;
        }
        if (from.sink !== null && (into.sink === null || from.sink.node.range[0] < into.sink.node.range[0])) {
          into.sink = from.sink;
        }
        from.casModels.forEach((model) => into.casModels.add(model));
      };

      /** Every read of a variable is a field use: a local declared from a field, or a destructured field. */
      const reachOfVariable = (variable: Variable): Reach | null => {
        if (reachOf.has(variable)) {
          return reachOf.get(variable) ?? null;
        }
        reachOf.set(variable, null);
        const reach: Reach = { sink: null, casModels: new Set() };
        for (const reference of variable.references) {
          if (reference.isRead()) {
            classifyUse(reference.identifier as TSESTree.Node, reach);
          }
        }
        reachOf.set(variable, reach);
        return reach;
      };

      /** True when an identifier sits in the arguments of a write. */
      const insideWrite = (identifier: TSESTree.Node): boolean => {
        for (
          let current: TSESTree.Node | undefined = identifier;
          current != null && current !== index.fn;
          current = current.parent
        ) {
          const parent: TSESTree.Node | undefined = current.parent;
          if (
            parent?.type === AST_NODE_TYPES.CallExpression &&
            parent.callee !== current &&
            index.writes.has(parent)
          ) {
            return true;
          }
        }
        return false;
      };

      for (const read of reads) {
        if (firstLock < read.declarator.range[0] || lockFunctions.has(calleeName(read.call.callee) ?? '')) {
          continue;
        }
        checkRead(read, index, { reachOfVariable, classifyUse, insideWrite });
      }
    }

    function checkRead(
      read: RowRead,
      index: CallbackIndex,
      walk: {
        readonly reachOfVariable: (variable: Variable) => Reach | null;
        readonly classifyUse: (identifier: TSESTree.Node, reach: Reach) => void;
        readonly insideWrite: (identifier: TSESTree.Node) => boolean;
      },
    ): void {
      const reach: Reach = { sink: null, casModels: new Set() };
      const versionUses: TSESTree.Node[] = [];
      const names: string[] = [];
      const id = read.declarator.id;
      const declared = sourceCode.getDeclaredVariables(read.declarator);

      if (id.type === AST_NODE_TYPES.Identifier) {
        const variable = declared[0];
        if (variable === undefined) {
          return;
        }
        names.push(id.name);
        for (const reference of variable.references) {
          const identifier = reference.identifier as TSESTree.Node;
          const parent = identifier.parent;
          // Only a static field read is a decision: `row[key]` is not followed.
          if (
            parent?.type !== AST_NODE_TYPES.MemberExpression ||
            parent.object !== identifier ||
            parent.computed ||
            parent.property.type !== AST_NODE_TYPES.Identifier
          ) {
            continue;
          }
          const field = parent.property.name;
          if (versionFields.has(field)) {
            versionUses.push(identifier);
          } else if (!keyFields.has(field)) {
            walk.classifyUse(parent, reach);
          }
        }
      } else if (id.type === AST_NODE_TYPES.ObjectPattern) {
        for (const property of id.properties) {
          const key = keyName(property);
          if (property.type !== AST_NODE_TYPES.Property || (key !== null && keyFields.has(key))) {
            continue;
          }
          const valueRange = property.value.range;
          for (const variable of declared) {
            if (!variable.defs.some((def) => def.name.range[0] >= valueRange[0] && def.name.range[1] <= valueRange[1])) {
              continue;
            }
            names.push(variable.name);
            if (key !== null && versionFields.has(key)) {
              variable.references.forEach((reference) => {
                if (reference.isRead()) {
                  versionUses.push(reference.identifier as TSESTree.Node);
                }
              });
              continue;
            }
            const from = walk.reachOfVariable(variable);
            if (from !== null) {
              if (from.sink !== null && (reach.sink === null || from.sink.node.range[0] < reach.sink.node.range[0])) {
                reach.sink = from.sink;
              }
              from.casModels.forEach((model) => reach.casModels.add(model));
            }
          }
        }
      } else {
        return;
      }

      // A write after the read that pins a version, or an observed field, in
      // its where fails on a changed row: the read is then safe to act on.
      const after = read.declarator.range[1];
      const lastVersion = index.lastVersionWrite.get(read.model ?? '');
      const pinnedVersion = lastVersion !== undefined && lastVersion > after;
      const pinnedObserved =
        read.model === null ? reach.casModels.size > 0 : reach.casModels.has(read.model);
      if (pinnedVersion || pinnedObserved || versionUses.some(walk.insideWrite)) {
        return;
      }
      const first = reach.sink;
      if (first === null || first.node.range[0] <= after) {
        return;
      }
      context.report({
        node: read.call,
        messageId: 'readBeforeLock',
        data: {
          name: names.join(', '),
          sink: first.label,
          line: String(first.node.loc.start.line),
        },
      });
    }

    function enter(node: Callback): void {
      if (isTransactionCallbackOf(node, wrappers)) {
        checkCallback(node);
      }
    }

    return {
      ArrowFunctionExpression: enter,
      FunctionExpression: enter,
    };
  },
});
