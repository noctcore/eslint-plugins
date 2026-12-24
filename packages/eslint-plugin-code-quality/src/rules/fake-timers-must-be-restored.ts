/*
 * Ported from tsforge (MIT), https://github.com/boringstack-xyz/tsforge
 * Source: packages/core/src/rule-packs/test-conventions/rules/fake-timers-must-be-restored.ts
 * at commit 75100ffd54fafc4874375e28f6865198dcb91839.
 * Copyright (c) 2026 Aleksandar Grbic. See THIRD_PARTY_NOTICES.md for the license text.
 */
import path from 'node:path';

import { createFileCache } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchesAny } from '../utils/allowMatch';
import { calleeName, calleePath, isFunctionNode, LOOP_TYPES, runnerName } from '../utils/ast';

const RULE_NAME = 'fake-timers-must-be-restored';

export interface FakeTimersMustBeRestoredOptions {
  /** Method names that install fake timers (`jest.useFakeTimers`, `vi.useFakeTimers`). */
  readonly fakeTimerMethods?: readonly string[];
  /** Method names that restore real timers. Any one call anywhere in the file satisfies the rule. */
  readonly restoreTimerMethods?: readonly string[];
  /**
   * Follow relative imports whose binding this file calls (the shared-suite
   * shape: `runProviderContract(subject)`) and accept a restore call found in
   * that module's source.
   */
  readonly followImportedSuites?: boolean;
  /**
   * Globs matched against import specifiers. A file that imports and calls a
   * binding from a matching module is trusted to have its timers restored by
   * that module. Use for suites the rule cannot resolve on disk (path aliases,
   * workspace packages).
   */
  readonly sharedSuiteModules?: readonly string[];
  /** Report every fake clock without a restore, also one no later test can inherit. */
  readonly requireRestore?: boolean;
}

type RuleOptions = [FakeTimersMustBeRestoredOptions];
type MessageIds = 'timersNotRestored';

const DEFAULT_FAKE_TIMER_METHODS: readonly string[] = ['useFakeTimers'];
const DEFAULT_RESTORE_TIMER_METHODS: readonly string[] = ['useRealTimers'];
const DEFAULT_FOLLOW_IMPORTED_SUITES = true;
const DEFAULT_SHARED_SUITE_MODULES: readonly string[] = [];

/** Extensions tried, in order, when resolving a relative import to a file. */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const TESTS = new Set(['it', 'fit', 'test', 'specify']);
const SUITES = new Set(['describe', 'fdescribe', 'xdescribe', 'suite', 'context']);
const SETUP_HOOKS = new Set(['beforeAll', 'beforeEach', 'before']);
const NOT_TESTS = new Set(['step', 'afterEach', 'afterAll', 'use']);
/** Modifiers and run options under which tests do not run in source order. */
const UNORDERED = ['concurrent', 'shuffle'];
/** Calls that make a runner under a name of the file's choice, whose tests are then not seen. */
const RUNNER_MAKERS = new Set(['it.extend', 'test.extend']);
/** Modifiers that give a runner a condition, not a table: `describe.runIf(ok)(...)` runs once. */
const CONDITIONS = new Set(['skipIf', 'runIf', 'todoIf', 'if']);

const methodList: JSONSchema4 = {
  type: 'array',
  items: { type: 'string', minLength: 1 },
  uniqueItems: true,
  minItems: 1,
};

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fakeTimerMethods: methodList,
    restoreTimerMethods: methodList,
    followImportedSuites: { type: 'boolean' },
    sharedSuiteModules: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    requireRestore: { type: 'boolean' },
  },
};

/*
 * The restore for a shared test suite often lives in the suite module, not in
 * the spec that runs it: the spec installs fake timers inside a helper it hands
 * to `runXContract(subject)`, and the suite's own `afterEach` restores them.
 * A per-file check misfires on that shape, so the rule follows the relative
 * imports this file actually calls and reads their source for a restore call.
 * The read is one level deep and text-based (a restore named in a comment also
 * counts), and results are cached per file modification time.
 */
const sourceCache = createFileCache((text) => text);

function readSource(file: string): string | null {
  return sourceCache.get(file) ?? null;
}

/** Resolve a relative specifier the way a bundler would: as-is, with an extension, or as a directory index. */
function resolveRelative(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  // `./suite.js` written for NodeNext resolution usually points at `./suite.ts`.
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/u, '');
  const candidates = [
    base,
    ...RESOLVE_EXTENSIONS.map((ext) => stem + ext),
    ...RESOLVE_EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (readSource(candidate) !== null) {
      return candidate;
    }
  }
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** True when some binding this import declares is called somewhere in the file. */
function importIsCalled(
  sourceCode: TSESLint.SourceCode,
  declaration: TSESTree.ImportDeclaration,
): boolean {
  return sourceCode.getDeclaredVariables(declaration).some((variable) =>
    variable.references.some((reference) => {
      const parent = reference.identifier.parent;
      if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee === reference.identifier) {
        return true;
      }
      // `suite.run(subject)` on a namespace or default import.
      return (
        parent.type === AST_NODE_TYPES.MemberExpression &&
        parent.object === reference.identifier &&
        parent.parent.type === AST_NODE_TYPES.CallExpression &&
        parent.parent.callee === parent
      );
    }),
  );
}

type RunnerKind = 'test' | 'suite' | 'hook';

/** What a runner call declares: `it(...)`, `test.describe(...)`, `beforeEach(...)`. Else null. */
function runnerKind(node: TSESTree.CallExpression): RunnerKind | null {
  const root = runnerName(node.callee);
  if (root === null) {
    return null;
  }
  const members = calleePath(node.callee)?.split('.') ?? [root];
  const last = members.at(-1) ?? root;
  if (SETUP_HOOKS.has(last) && (members.length === 1 || root === 'test')) {
    return 'hook';
  }
  if (SUITES.has(root) || (root === 'test' && members.includes('describe'))) {
    return 'suite';
  }
  // `it.each(table)` names no test yet, and `test.step` or `test.afterEach` are not tests.
  return TESTS.has(root) && node.arguments.length > 1 && !NOT_TESTS.has(last) ? 'test' : null;
}

/** The nearest suite call whose callback holds `node`, or null at the top level. */
function enclosingSuite(node: TSESTree.Node): TSESTree.CallExpression | null {
  for (let child: TSESTree.Node = node; child.parent; child = child.parent) {
    const parent: TSESTree.Node = child.parent;
    if (
      parent.type === AST_NODE_TYPES.CallExpression &&
      parent.arguments.some((argument) => argument === child) &&
      runnerKind(parent) === 'suite'
    ) {
      return parent;
    }
  }
  return null;
}

/**
 * True for a hook installed by a helper function rather than by a suite callback: the nearest
 * function around the call is not one, so the hook lands wherever that function is called.
 */
function inHelper(node: TSESTree.Node): boolean {
  for (let child: TSESTree.Node = node; child.parent; child = child.parent) {
    if (isFunctionNode(child)) {
      return (
        child.parent.type !== AST_NODE_TYPES.CallExpression || runnerKind(child.parent) !== 'suite'
      );
    }
  }
  return false;
}

/** True when a runner call sets `name` in an options object: `describe(x, { repeats: 3 }, fn)`. */
function hasRunOption(node: TSESTree.CallExpression, name: string): boolean {
  return node.arguments.some(
    (argument) =>
      argument.type === AST_NODE_TYPES.ObjectExpression &&
      argument.properties.some((property) => {
        if (property.type !== AST_NODE_TYPES.Property) {
          return false;
        }
        const { key } = property;
        // `{ shuffle: true }` and `{ 'shuffle': true }`.
        return (
          (key.type === AST_NODE_TYPES.Identifier && key.name === name) ||
          (key.type === AST_NODE_TYPES.Literal && key.value === name)
        );
      }),
  );
}

/**
 * The tests a fake clock is meant for, judged by where the call sits: the whole file (module
 * level, or a top-level `beforeAll` / `beforeEach`), one suite (its hook), one test, or the
 * body of a suite, which runs before any test of the file. Null when the order cannot be read:
 * a helper function, also one that installs a hook, an `afterEach`, a callback the runner runs at
 * an unknown time.
 */
function fakeScope(
  node: TSESTree.CallExpression,
): { readonly call: TSESTree.CallExpression | null; readonly atCollection: boolean } | null {
  let inCallback = false;
  for (let child: TSESTree.Node = node; child.parent; child = child.parent) {
    const parent: TSESTree.Node = child.parent;
    if (!isFunctionNode(child)) {
      continue;
    }
    if (parent.type !== AST_NODE_TYPES.CallExpression || parent.callee === child) {
      return null;
    }
    const kind = runnerKind(parent);
    if (kind === 'test') {
      return { call: parent, atCollection: false };
    }
    if (kind === 'hook') {
      return inHelper(parent) ? null : { call: enclosingSuite(parent), atCollection: false };
    }
    if (kind === 'suite') {
      return inCallback ? null : { call: parent, atCollection: true };
    }
    inCallback = true;
  }
  // An inline callback at module level may run at any time.
  return inCallback ? null : { call: null, atCollection: false };
}

/** True when a test is declared by a function something else calls later, so source order lies. */
function declaredOutOfOrder(node: TSESTree.CallExpression): boolean {
  for (let child: TSESTree.Node = node; child.parent; child = child.parent) {
    if (isFunctionNode(child) && child.parent.type !== AST_NODE_TYPES.CallExpression) {
      return true;
    }
  }
  return false;
}

/**
 * True for a loop, a callback of a call that is not a runner's, a suite or test with `repeats`, or
 * one called on the result of another call (a `.each` / `.for` table) that is not a condition.
 */
function mayRepeat(node: TSESTree.Node): boolean {
  if (LOOP_TYPES.has(node.type)) {
    return true;
  }
  if (isFunctionNode(node)) {
    return node.parent.type === AST_NODE_TYPES.CallExpression && runnerKind(node.parent) === null;
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (runnerKind(node) !== null && hasRunOption(node, 'repeats')) {
    return true;
  }
  const { callee } = node;
  const table =
    callee.type === AST_NODE_TYPES.CallExpression
      ? callee.callee
      : callee.type === AST_NODE_TYPES.TaggedTemplateExpression
        ? callee.tag
        : null;
  return table !== null && !CONDITIONS.has(calleeName(table) ?? '');
}

/** Where the outermost block that may run `node` again starts, or null when it runs once. */
function repeatStart(node: TSESTree.Node): number | null {
  let start: number | null = null;
  for (let current: TSESTree.Node = node; current.parent; current = current.parent) {
    if (mayRepeat(current)) {
      start = current.range[0];
    }
  }
  return start;
}

/**
 * The fake timer calls a later test can inherit: one that runs after the call, outside the
 * tests the clock is meant for, with no fake clock of its own. Source order is run order,
 * except in a block that may run again, where every test of the block counts as later, and a
 * clock faked while the file is collected, which every test comes after. A file that declares no
 * test (a helper, a setup module) or whose run order cannot be read keeps every call.
 */
function inheritedCalls<T extends { readonly node: TSESTree.CallExpression }>(
  fakeCalls: readonly T[],
  tests: readonly TSESTree.CallExpression[],
  unreadable: boolean,
): readonly T[] {
  if (unreadable || tests.length === 0 || tests.some(declaredOutOfOrder)) {
    return fakeCalls;
  }
  const scoped = fakeCalls.map((fake) => ({ fake, scope: fakeScope(fake.node) }));
  if (scoped.some(({ scope }) => scope !== null && scope.call === null)) {
    return scoped.filter(({ scope }) => scope === null).map(({ fake }) => fake);
  }
  const faked = new Set<TSESTree.Node>();
  for (const { scope } of scoped) {
    if (scope?.call) {
      faked.add(scope.call);
    }
  }
  let lastOnRealClock = -1;
  for (const test of tests) {
    let current: TSESTree.Node | null | undefined = test;
    while (current && !faked.has(current)) {
      current = current.parent;
    }
    if (!current) {
      lastOnRealClock = Math.max(lastOnRealClock, test.range[0]);
    }
  }
  return scoped
    .filter(({ scope }) => {
      if (!scope?.call) {
        return true;
      }
      const after = scope.atCollection ? 0 : (repeatStart(scope.call) ?? scope.call.range[1]);
      return lastOnRealClock >= after;
    })
    .map(({ fake }) => fake);
}

/** The called method name for `name()` or a non-computed `obj.name()`, else null. */
function calledMethodName(node: TSESTree.CallExpression): string | null {
  const callee = node.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name;
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    return callee.property.name;
  }
  return null;
}

export const fakeTimersMustBeRestoredRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require `useRealTimers()` where a later test could inherit a fake clock from `useFakeTimers()`.',
    },
    schema: [optionSchema],
    messages: {
      timersNotRestored:
        '`{{method}}()` is called without a matching restore call, so fake timers leak into other tests. Call `useRealTimers()` in an `afterEach`, here or in the shared suite this file runs.',
    },
  },
  defaultOptions: [
    {
      fakeTimerMethods: [...DEFAULT_FAKE_TIMER_METHODS],
      restoreTimerMethods: [...DEFAULT_RESTORE_TIMER_METHODS],
      followImportedSuites: DEFAULT_FOLLOW_IMPORTED_SUITES,
      sharedSuiteModules: [...DEFAULT_SHARED_SUITE_MODULES],
      requireRestore: false,
    },
  ],
  create(context, [options]) {
    const fakeMethods = new Set(options.fakeTimerMethods ?? DEFAULT_FAKE_TIMER_METHODS);
    const restoreMethodList = options.restoreTimerMethods ?? DEFAULT_RESTORE_TIMER_METHODS;
    const restoreMethods = new Set(restoreMethodList);
    const followImportedSuites = options.followImportedSuites ?? DEFAULT_FOLLOW_IMPORTED_SUITES;
    const sharedSuiteModules = options.sharedSuiteModules ?? DEFAULT_SHARED_SUITE_MODULES;
    const restoreCallPattern = new RegExp(
      `\\b(?:${restoreMethodList.map(escapeRegExp).join('|')})\\s*\\(`,
      'u',
    );
    const fakeCalls: { node: TSESTree.CallExpression; method: string }[] = [];
    const imports: TSESTree.ImportDeclaration[] = [];
    const tests: TSESTree.CallExpression[] = [];
    const requireRestore = options.requireRestore ?? false;
    let hasRestore = false;
    /** Set by a runner under another name, or by concurrent or shuffled tests. */
    let unreadable = false;

    /** True when a called import is a declared shared suite, or its source restores timers. */
    function restoredByImportedSuite(): boolean {
      return imports.some((declaration) => {
        const specifier = declaration.source.value;
        if (!importIsCalled(context.sourceCode, declaration)) {
          return false;
        }
        if (matchesAny(specifier, sharedSuiteModules)) {
          return true;
        }
        if (!followImportedSuites || !specifier.startsWith('.')) {
          return false;
        }
        const resolved = resolveRelative(context.filename, specifier);
        const text = resolved === null ? null : readSource(resolved);
        return text !== null && restoreCallPattern.test(text);
      });
    }

    return {
      ImportDeclaration(node: TSESTree.ImportDeclaration): void {
        if (node.importKind !== 'type') {
          imports.push(node);
        }
      },
      CallExpression(node: TSESTree.CallExpression): void {
        const kind = runnerKind(node);
        if (kind === 'test') {
          tests.push(node);
        }
        unreadable ||=
          RUNNER_MAKERS.has(calleePath(node.callee) ?? '') ||
          (kind !== null && UNORDERED.some((name) => hasRunOption(node, name)));
        const method = calledMethodName(node);
        if (method === null) {
          return;
        }
        if (fakeMethods.has(method)) {
          fakeCalls.push({ node, method });
        }
        if (restoreMethods.has(method)) {
          hasRestore = true;
        }
      },
      MemberExpression(node: TSESTree.MemberExpression): void {
        // `it.concurrent`, `describe.shuffle.each(table)` and an alias of either.
        // The name first: finding the root walks the chain.
        if (UNORDERED.includes(calleeName(node) ?? '')) {
          const root = runnerName(node) ?? '';
          unreadable ||= TESTS.has(root) || SUITES.has(root);
        }
      },
      'Program:exit'(): void {
        if (fakeCalls.length === 0 || hasRestore || restoredByImportedSuite()) {
          return;
        }
        const reported = requireRestore
          ? fakeCalls
          : inheritedCalls(fakeCalls, tests, unreadable);
        for (const { node, method } of reported) {
          context.report({ node, messageId: 'timersNotRestored', data: { method } });
        }
      },
    };
  },
});
