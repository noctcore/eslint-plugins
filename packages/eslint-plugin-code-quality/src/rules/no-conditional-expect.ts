/*
 * Ported from tsforge (MIT), https://github.com/boringstack-xyz/tsforge
 * Source: packages/core/src/rule-packs/test-conventions/rules/no-conditional-expect.ts
 * at commit 75100ffd54fafc4874375e28f6865198dcb91839.
 * Copyright (c) 2026 Aleksandar Grbic. See THIRD_PARTY_NOTICES.md for the license text.
 */
import { variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { calleeMatchText, LOOP_TYPES, runnerName, unwrapTypeWrappers } from '../utils/ast';

const RULE_NAME = 'no-conditional-expect';

export interface NoConditionalExpectOptions {
  /** Treat an `expect` in an `if`, `switch` case, ternary or `&&` / `||` / `??` as conditional. */
  readonly checkBranches?: boolean;
  /** Treat an `expect` inside a loop body as conditional (the loop may run zero times). */
  readonly checkLoops?: boolean;
}

type RuleOptions = [NoConditionalExpectOptions];
type MessageIds = 'conditionalExpect';

/*
 * Off by default. The tsforge original treats every loop as conditional, but
 * on a real 650-file suite that flagged 164 table-driven loops (mostly over
 * literal arrays and constant maps) for every 9 genuine branches. Jest's own
 * `no-conditional-expect` makes the same call. Turn it on to also catch a loop
 * over a collection that may be empty.
 */
const DEFAULT_CHECK_LOOPS = false;

/*
 * Off by default. Most branches in a test cannot skip a check: they narrow a type
 * whose condition was just asserted, assert on both arms or filter a table on
 * purpose, and telling those apart from a real gap takes the test data. A `catch`
 * is different: it runs only when something throws.
 */
const DEFAULT_CHECK_BRANCHES = false;

const BRANCH_TYPES = new Set<AST_NODE_TYPES>([
  AST_NODE_TYPES.IfStatement,
  AST_NODE_TYPES.SwitchCase,
  AST_NODE_TYPES.ConditionalExpression,
  AST_NODE_TYPES.LogicalExpression,
]);

/** Callees whose callback is a test or suite body: the conditional search stops there. */
const RUNNERS = new Set(['it', 'test', 'describe', 'suite']);

/** `expect.assertions(n)` / `expect.hasAssertions()` make a skipped branch fail the test. */
const ASSERTION_COUNT_GUARDS = new Set(['assertions', 'hasAssertions']);

/** Calls that fail the test wherever they run. */
const FAILING_CALLS = new Set(['expect.unreachable', 'expect.fail', 'assert.fail', 'fail']);

/**
 * Classes the failing step's own error can be an instance of: a runner's assertion error, or the
 * `TypeError` / `ReferenceError` thrown where the runner has no such helper.
 */
const FAILURE_CLASSES = new Set([
  'Error',
  'Object',
  'AssertionError',
  'TypeError',
  'ReferenceError',
]);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    checkBranches: { type: 'boolean' },
    checkLoops: { type: 'boolean' },
  },
};

type FunctionNode =
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionExpression
  | TSESTree.FunctionDeclaration;

/** `expect(...)` or `obj.expect(...)` on an identifier (`t.expect`, `chai.expect`), not supertest's `.expect(200)`. */
function isExpectCall(node: TSESTree.CallExpression): boolean {
  const callee = node.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name === 'expect';
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === 'expect'
  );
}

function isAssertionCountGuard(node: TSESTree.CallExpression): boolean {
  const callee = node.callee;
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.object.name === 'expect' &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    ASSERTION_COUNT_GUARDS.has(callee.property.name)
  );
}

function isRunnerCallback(node: FunctionNode): boolean {
  const parent = node.parent;
  if (
    parent.type !== AST_NODE_TYPES.CallExpression ||
    !parent.arguments.some((argument) => argument === node)
  ) {
    return false;
  }
  const name = runnerName(parent.callee);
  return name !== null && RUNNERS.has(name);
}

function isFunctionNode(node: TSESTree.Node): node is FunctionNode {
  return (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionDeclaration
  );
}

/** True when `child` is the part of `node` that runs unconditionally (an `if` test, a loop's init). */
function isUnconditionalPart(node: TSESTree.Node, child: TSESTree.Node): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return node.test === child;
    case AST_NODE_TYPES.LogicalExpression:
      return node.left === child;
    case AST_NODE_TYPES.SwitchCase:
      return node.test === child;
    case AST_NODE_TYPES.ForStatement:
      return node.init === child;
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return node.right === child;
    default:
      return false;
  }
}

/** `expect.unreachable()`, `fail()` or `expect(true).toBe(false)`. */
function alwaysFails(node: TSESTree.Node, sourceCode: TSESLint.SourceCode): boolean {
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const { callee } = node;
  if (FAILING_CALLS.has(calleeMatchText(callee) ?? '')) {
    // A `fail` the file declares or imports may return normally.
    return callee.type !== AST_NODE_TYPES.Identifier || !variableOf(callee, sourceCode)?.defs.length;
  }
  const actual =
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.CallExpression &&
    isExpectCall(callee.object) &&
    calleeMatchText(callee) === '.toBe'
      ? callee.object.arguments[0]
      : undefined;
  const expected = node.arguments[0];
  return (
    actual?.type === AST_NODE_TYPES.Literal &&
    expected?.type === AST_NODE_TYPES.Literal &&
    typeof actual.value === 'boolean' &&
    typeof expected.value === 'boolean' &&
    actual.value !== expected.value
  );
}

/**
 * True for a class the file imports or declares, also as a member of an import. A variable or a
 * parameter is not one: an alias or a test table row can hold `Error` itself.
 */
function isOwnClass(node: TSESTree.Node, sourceCode: TSESLint.SourceCode): boolean {
  const name = calleeMatchText(node)?.split('.').at(-1);
  if (name === undefined || FAILURE_CLASSES.has(name)) {
    return false;
  }
  let root = node;
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    root = root.object;
  }
  if (root.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const definition = variableOf(root, sourceCode)?.defs[0];
  if (definition?.type === 'ClassName') {
    return root === node;
  }
  return (
    definition?.type === 'ImportBinding' &&
    !isAlias(definition.node) &&
    !FAILURE_CLASSES.has(importedName(definition.node))
  );
}

/** `import Failure = errors.AssertionError` can stand for anything; `import errors = require('./errors')` is an import. */
function isAlias(node: TSESTree.Node): boolean {
  return (
    node.type === AST_NODE_TYPES.TSImportEqualsDeclaration &&
    node.moduleReference.type !== AST_NODE_TYPES.TSExternalModuleReference
  );
}

/** The name an import has in its own module, or an empty string for a default or namespace import. */
function importedName(node: TSESTree.Node): string {
  if (node.type !== AST_NODE_TYPES.ImportSpecifier) {
    return '';
  }
  return node.imported.type === AST_NODE_TYPES.Identifier ? node.imported.name : node.imported.value;
}

/** Matchers that hold a value against the one the test wrote down. */
const COMPARING_MATCHERS = new Set([
  'toBe',
  'toContain',
  'toContainEqual',
  'toEqual',
  'toMatch',
  'toMatchInlineSnapshot',
  'toMatchObject',
  'toStrictEqual',
  'toThrow',
  'toThrowError',
]);

/** True for `error`, `(error as E).response.status`, `error.toString()` and `String(error)`. */
function readsFrom(node: TSESTree.Node, caught: string): boolean {
  let current = node;
  for (;;) {
    current = unwrapTypeWrappers(current);
    if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
    } else if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = current.object;
    } else if (current.type !== AST_NODE_TYPES.CallExpression) {
      return current.type === AST_NODE_TYPES.Identifier && current.name === caught;
    } else if (current.callee.type === AST_NODE_TYPES.MemberExpression) {
      current = current.callee.object;
    } else {
      const [argument] = current.arguments;
      return (
        calleeMatchText(current.callee) === 'String' &&
        argument?.type === AST_NODE_TYPES.Identifier &&
        argument.name === caught
      );
    }
  }
}

/**
 * A value the test's own failure holds as well: `undefined`, `'Error'`, `Error`,
 * `expect.any(String)`, or an object that asks for nothing else.
 */
function takesAnything(wrapped: TSESTree.Node): boolean {
  const node = unwrapTypeWrappers(wrapped);
  switch (node.type) {
    case AST_NODE_TYPES.CallExpression:
      return calleeMatchText(node.callee)?.startsWith('expect.') ?? false;
    case AST_NODE_TYPES.Identifier:
      return node.name === 'undefined' || node.name === 'Error';
    case AST_NODE_TYPES.Literal:
      return node.value === 'Error';
    case AST_NODE_TYPES.UnaryExpression:
      return node.operator === 'void';
    case AST_NODE_TYPES.ObjectExpression:
      return (node.properties ?? []).every(
        (property) => property.type === AST_NODE_TYPES.Property && takesAnything(property.value),
      );
    default:
      return false;
  }
}

/**
 * `expect(error.message).toBe('boom')`, or `expect(error).toBeInstanceOf(LoadError)` for a class of
 * the code's own: an assertion that the failure ending the `try` does not pass.
 */
function rejectsOtherErrors(
  node: TSESTree.Node,
  caught: string,
  sourceCode: TSESLint.SourceCode,
): boolean {
  if (
    node.type !== AST_NODE_TYPES.CallExpression ||
    node.callee.type !== AST_NODE_TYPES.MemberExpression ||
    node.callee.object.type !== AST_NODE_TYPES.CallExpression
  ) {
    return false;
  }
  const subject = node.callee.object.arguments[0];
  const expected = node.arguments[0];
  if (!isExpectCall(node.callee.object) || subject === undefined || expected === undefined) {
    return false;
  }
  const matcher = node.callee.property;
  const name = matcher.type === AST_NODE_TYPES.Identifier ? matcher.name : '';
  if (name === 'toBeInstanceOf') {
    const value = unwrapTypeWrappers(subject);
    return (
      value.type === AST_NODE_TYPES.Identifier &&
      value.name === caught &&
      isOwnClass(expected, sourceCode)
    );
  }
  // `toBe(error.message)` holds the caught error against itself.
  return (
    COMPARING_MATCHERS.has(name) &&
    readsFrom(subject, caught) &&
    !takesAnything(expected) &&
    !readsFrom(expected, caught)
  );
}

/** Statements that cannot leave a `try` before its end without throwing. */
const STRAIGHT_STATEMENTS = new Set<AST_NODE_TYPES>([
  AST_NODE_TYPES.ExpressionStatement,
  AST_NODE_TYPES.VariableDeclaration,
]);

/** Chain words whose assertion settles only when its promise does. */
const DEFERRED = new Set(['resolves', 'rejects', 'eventually', 'rejected', 'rejectedWith', 'fulfilled', 'become']);

/**
 * `expect(value).toBe(1)`, awaited or not, on something other than a literal. A `.resolves`,
 * `.rejects`, `.eventually` or a promise ending of chai-as-promised checks nothing before the `try`
 * ends unless it is awaited.
 */
function isAssertion(node: TSESTree.Expression): boolean {
  const awaited = node.type === AST_NODE_TYPES.AwaitExpression;
  const call = awaited ? node.argument : node;
  if (call.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  let current: TSESTree.Node = call.callee;
  let deferred = false;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    deferred ||=
      current.property.type === AST_NODE_TYPES.Identifier && DEFERRED.has(current.property.name);
    current = current.object;
    if (current.type === AST_NODE_TYPES.CallExpression && isExpectCall(current)) {
      const [subject] = current.arguments;
      return (awaited || !deferred) && subject !== undefined && subject.type !== AST_NODE_TYPES.Literal;
    }
  }
  return false;
}

/**
 * True for a `try` that does not reach its end quietly: straight statements, then a `throw`, a
 * failing call or an assertion.
 */
function throwsOrAsserts(block: TSESTree.BlockStatement, sourceCode: TSESLint.SourceCode): boolean {
  const last = block.body?.at(-1);
  return (
    last !== undefined &&
    block.body.slice(0, -1).every(({ type }) => STRAIGHT_STATEMENTS.has(type)) &&
    (last.type === AST_NODE_TYPES.ThrowStatement ||
      (last.type === AST_NODE_TYPES.ExpressionStatement &&
        (alwaysFails(last.expression, sourceCode) || isAssertion(last.expression))))
  );
}

/**
 * True for a `catch` that a test cannot pass without: either way the `try` ends, something is
 * checked. It throws and the `catch` turns down any other error than the expected one, or it has
 * asserted on its last line.
 */
function cannotBeSkipped(clause: TSESTree.CatchClause, sourceCode: TSESLint.SourceCode): boolean {
  if (
    clause.param?.type !== AST_NODE_TYPES.Identifier ||
    !throwsOrAsserts(clause.parent.block, sourceCode)
  ) {
    return false;
  }
  for (const statement of clause.body.body ?? []) {
    if (
      statement.type === AST_NODE_TYPES.ExpressionStatement &&
      rejectsOtherErrors(statement.expression, clause.param.name, sourceCode)
    ) {
      return true;
    }
    if (!STRAIGHT_STATEMENTS.has(statement.type)) {
      return false;
    }
  }
  return false;
}

export const noConditionalExpectRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow `expect()` inside a `catch` that may not run (branches and loops by option): a skipped assertion lets a broken test pass.',
    },
    schema: [optionSchema],
    messages: {
      conditionalExpect:
        'This `expect()` sits inside a `catch`, branch or loop that may not run, so the test can pass without asserting anything. Assert unconditionally, or add `expect.assertions(n)` to the test.',
    },
  },
  defaultOptions: [{ checkBranches: DEFAULT_CHECK_BRANCHES, checkLoops: DEFAULT_CHECK_LOOPS }],
  create(context, [options]) {
    const checkBranches = options.checkBranches ?? DEFAULT_CHECK_BRANCHES;
    const checkLoops = options.checkLoops ?? DEFAULT_CHECK_LOOPS;
    const pending = new Map<FunctionNode | null, TSESTree.CallExpression[]>();
    const guarded = new Set<FunctionNode | null>();
    /** `cannotBeSkipped` reads the whole `try`, and is asked once for every `expect` in a `catch`. */
    const unskippable = new WeakMap<TSESTree.CatchClause, boolean>();

    function isConditional({ type }: TSESTree.Node): boolean {
      return (
        (checkBranches && BRANCH_TYPES.has(type)) || (checkLoops && LOOP_TYPES.has(type))
      );
    }

    function isSkippableCatch(node: TSESTree.Node): boolean {
      if (node.type !== AST_NODE_TYPES.CatchClause) {
        return false;
      }
      if (checkBranches) {
        return true;
      }
      let safe = unskippable.get(node);
      if (safe === undefined) {
        safe = cannotBeSkipped(node, context.sourceCode);
        unskippable.set(node, safe);
      }
      return !safe;
    }

    /**
     * Walk up from `node` to the enclosing test or suite callback (or the
     * program). Returns that boundary and whether a conditional ancestor lies
     * between. Stopping at the runner callback keeps a suite-level
     * `for (const c of cases) it(...)` from flagging the expects inside it.
     */
    function scan(node: TSESTree.Node): { boundary: FunctionNode | null; conditional: boolean } {
      let conditional = false;
      let child: TSESTree.Node = node;
      // `Program.parent` is typed `undefined` but is `null` at runtime.
      let current: TSESTree.Node | null | undefined = node.parent;
      while (current !== undefined && current !== null) {
        if (isFunctionNode(current) && isRunnerCallback(current)) {
          return { boundary: current, conditional };
        }
        if (
          isSkippableCatch(current) ||
          (isConditional(current) && !isUnconditionalPart(current, child))
        ) {
          conditional = true;
        }
        child = current;
        current = current.parent;
      }
      return { boundary: null, conditional };
    }

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        if (isAssertionCountGuard(node)) {
          guarded.add(scan(node).boundary);
          return;
        }
        if (!isExpectCall(node)) {
          return;
        }
        const { boundary, conditional } = scan(node);
        if (!conditional) {
          return;
        }
        const list = pending.get(boundary) ?? [];
        list.push(node);
        pending.set(boundary, list);
      },
      'Program:exit'(): void {
        for (const [boundary, calls] of pending) {
          if (guarded.has(boundary)) {
            continue;
          }
          for (const call of calls) {
            context.report({ node: call, messageId: 'conditionalExpect' });
          }
        }
      },
    };
  },
});
