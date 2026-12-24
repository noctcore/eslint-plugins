/*
 * Ported from tsforge `typescript-core/fetch-must-check-ok`
 * (https://github.com/boringstack-xyz/tsforge, commit 75100ffd, MIT).
 * Adapted to noctcore's createRule, a visitor-keys walker, and a
 * `fetchFunctions` option. The detection logic is unchanged.
 *
 * MIT License
 *
 * Copyright (c) 2026 Aleksandar Grbic
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import {
  enclosingFunction,
  fetchCalleesSchema,
  isFunctionNode,
  matchFetchCallee,
  normalizeFetchCallees,
  type FetchCalleeEntry,
  unwrapTypeWrappers,
  type VisitorKeys,
  variableOf,
  walkSome,
} from '@noctcore/eslint-utils';
import {
  AST_NODE_TYPES,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

export const RULE_NAME = 'fetch-must-check-ok';

export interface FetchMustCheckOkOptions {
  /**
   * Callees whose result is a `Response`: a string, bare (`fetch`) or dotted
   * (`globalThis.fetch`, `http.fetchWithRetry`), or an object
   * (`{ object: 'http', name: 'get' }`). Default `['fetch']`. The same list works
   * for async-safety `require-fetch-timeout` and security
   * `no-user-controlled-fetch-url`.
   */
  readonly fetchCallees?: readonly FetchCalleeEntry[];
  /** @deprecated Use `fetchCallees`. */
  readonly fetchFunctions?: readonly string[];
}

type RuleOptions = [FetchMustCheckOkOptions];
type MessageIds = 'missingOkCheck';

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fetchCallees: fetchCalleesSchema(
      'Callees whose result is a `Response`: a string such as `http.fetchWithRetry`, or an object with `name` and `object`. Default `["fetch"]`; setting it replaces the default.',
    ),
    fetchFunctions: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      uniqueItems: true,
      description:
        'Deprecated alias of `fetchCallees`, kept through 1.x. When both are set, the two lists are combined.',
    },
  },
};

/** The two properties that can carry a verdict about the response. They are not
 *  equivalent: `ok` IS the verdict, whereas `status` is a number that has to be
 *  compared before it means anything (see `climb`). */
const OK_PROP = 'ok';
const OK_PROPS = new Set([OK_PROP, 'status']);

/** Calls that act as a check even though they are not syntactically a test.
 *
 * Anchored on purpose. An open prefix match would accept `expectedStatus` and
 * `asserted`, letting a plain read masquerade as a check, a false negative in
 * a security gate. A camelCase continuation (`assertResponseOk`) is a real
 * assertion helper and still matches; a lowercase one is a different word. */
const ASSERTION_NAMES =
  /^(?:[Aa]ssert|[Ii]nvariant|[Ee]nsure|[Ee]xpect)(?:[A-Z_]\w*)?$/u;

const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=']);

/** What a test says about the response when it is true.
 *
 * `res.ok` and `res.status < 400` mean it succeeded; `!res.ok` and
 * `res.status >= 400` mean it failed. Polarity picks which BRANCH is safe to
 * parse in: a body may be read where the response is known good, never where it
 * is known bad: `if (res.ok === false) return res.json()` parses precisely the
 * error payload.
 *
 * `opaque` is a comparison the rule cannot place, such as `res.status === 404`.
 * It guards ONE failure and says nothing about the rest, so it counts as no
 * check at all rather than as a check in whichever direction is convenient. */
type Polarity = 'positive' | 'negative' | 'opaque';

/** Where errors begin. `res.ok` is narrower than this (it is true only for
 *  200-299), but 3xx are redirects rather than failures, and code that tests
 *  `status < 400` is making the usual success/error split. A threshold that
 *  sits anywhere else splits neither. */
const FIRST_ERROR_STATUS = 400;

function literalValue(node: TSESTree.Node): number | boolean | undefined {
  if (node.type !== AST_NODE_TYPES.Literal) {
    return undefined;
  }

  return typeof node.value === 'number' || typeof node.value === 'boolean'
    ? node.value
    : undefined;
}

/** Read the comparison as if the response were on the left. */
function mirror(operator: string): string {
  switch (operator) {
    case '<':
      return '>';
    case '<=':
      return '>=';
    case '>':
      return '<';
    case '>=':
      return '<=';
    default:
      return operator;
  }
}

function booleanPolarity(operator: string, value: boolean): Polarity {
  if (operator === '===' || operator === '==') {
    return value ? 'positive' : 'negative';
  }

  if (operator === '!==' || operator === '!=') {
    return value ? 'negative' : 'positive';
  }

  return 'opaque';
}

/** A status comparison only takes a side when it splits success from failure.
 *  `=== 404` does not: it catches one error and lets every other one through. */
function statusPolarity(operator: string, value: number): Polarity {
  const isSuccessCode = value >= 200 && value < 300;

  switch (operator) {
    case '===':
    case '==':
      return isSuccessCode ? 'positive' : 'opaque';
    case '!==':
    case '!=':
      return isSuccessCode ? 'negative' : 'opaque';
    case '<':
      return value <= FIRST_ERROR_STATUS ? 'positive' : 'opaque';
    case '<=':
      return value < FIRST_ERROR_STATUS ? 'positive' : 'opaque';
    // A failure test is only useful for what it says about the OTHER side, so
    // what matters is that everything below the threshold is a success:
    // `>= 300` and `>= 400` both leave only good responses behind, while
    // `>= 500` leaves every 4xx there.
    case '>=':
      return value <= FIRST_ERROR_STATUS ? 'negative' : 'opaque';
    case '>':
      return value < FIRST_ERROR_STATUS ? 'negative' : 'opaque';
    default:
      return 'opaque';
  }
}

/** Which way a comparison points, given which side the response sits on. */
function comparisonPolarity(
  node: TSESTree.BinaryExpression,
  readIsLeft: boolean
): Polarity {
  const value = literalValue(readIsLeft ? node.right : node.left);
  const operator = readIsLeft ? node.operator : mirror(node.operator);

  if (typeof value === 'boolean') {
    return booleanPolarity(operator, value);
  }

  return typeof value === 'number' ? statusPolarity(operator, value) : 'opaque';
}

/** True when the failing side of a status comparison holds no success: a test for
 *  200, or a split at 300 or above. `=== 204` and `>= 200` say enough about the
 *  success branch (see `statusPolarity`), but their other side is ordinary data. */
function separatesFailures(operator: string, value: number): boolean {
  switch (operator) {
    case '<':
    case '>=':
      return value >= 300;
    case '<=':
    case '>':
      return value >= 299;
    default:
      return value === 200;
  }
}

/** A syntactic check of the response, resolved back to what governs it. */
interface ICheck {
  /** The `if`/ternary/loop, `&&`, or assertion call the read feeds. */
  owner: TSESTree.Node;
  polarity: Polarity;
  /** The read was compared to something, or handed to an assertion. A bare
   *  `if (res.status)` is neither, and is true for 404 as much as for 200. */
  compared: boolean;
  /** The read is one operand of a larger `&&`. The test can then be false
   *  while the response is fine, so the ELSE branch proves nothing. */
  underAnd: boolean;
  /** The read is one operand of a larger `||`. The test can then be true while
   *  the response is bad, so the THEN branch proves nothing. */
  underOr: boolean;
  /** Whatever fails the test, or passes it when negated, is a failed response.
   *  True for `ok`; a status comparison has to earn it. */
  isolatesFailure: boolean;
}

/** A non-computed `<object>.<prop>` read, e.g. `res.json` or `res.ok`. */
function propReadOn(
  node: TSESTree.Node,
  objectName: string,
  props: ReadonlySet<string> | string
): node is TSESTree.MemberExpression {
  if (node.type !== AST_NODE_TYPES.MemberExpression || node.computed) {
    return false;
  }

  if (
    node.object.type !== AST_NODE_TYPES.Identifier ||
    node.object.name !== objectName ||
    node.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }

  const name = node.property.name;

  return typeof props === 'string' ? name === props : props.has(name);
}

/** Every `<res>.json` read inside `root`.
 *
 * All of them, not the first: `if (preview) { if (!res.ok) throw; return
 * res.json(); } return res.json();` guards one parse and leaves the other
 * open, and stopping at the first would call the whole function checked. */
function findJsonReads(
  root: TSESTree.Node,
  keys: VisitorKeys,
  name: string
): TSESTree.MemberExpression[] {
  const reads: TSESTree.MemberExpression[] = [];

  walkSome(root, keys, (node) => {
    if (propReadOn(node, name, 'json')) {
      reads.push(node);
    }

    return false;
  });

  return reads;
}

function isAssertionName(node: TSESTree.Node): boolean {
  return (
    node.type === AST_NODE_TYPES.Identifier && ASSERTION_NAMES.test(node.name)
  );
}

/** Either half of a member callee can carry the meaning: `assert.ok(res.ok)`
 *  and `assert.equal(res.status, 200)` are named by the RECEIVER, while
 *  `t.assert(res.ok)` is named by the method. */
function isAssertionCallee(callee: TSESTree.Node): boolean {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return isAssertionName(callee);
  }

  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    (isAssertionName(callee.object) || isAssertionName(callee.property))
  );
}

/** Mutable state carried up the walk. */
interface IClimbState {
  polarity: Polarity;
  compared: boolean;
  underAnd: boolean;
  underOr: boolean;
  isolatesFailure: boolean;
}

/** Nodes that CONSUME a condition. Reaching one ends the walk either way: it
 *  yields a check, or the read was in some other position of it (an `if` body,
 *  a non-assertion argument) and is no check at all. */
const TERMINAL_TYPES = new Set<string>([
  AST_NODE_TYPES.IfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
  AST_NODE_TYPES.ConditionalExpression,
  AST_NODE_TYPES.SwitchStatement,
  AST_NODE_TYPES.CallExpression,
]);

/** Assertions that compare, mapped to the operator they stand for. */
const ASSERTION_OPERATORS = new Map<string, string>([
  ['equal', '==='],
  ['equals', '==='],
  ['strictEqual', '==='],
  ['deepEqual', '==='],
  ['deepStrictEqual', '==='],
  ['toBe', '==='],
  ['toEqual', '==='],
  ['toStrictEqual', '==='],
  ['notEqual', '!=='],
  ['notStrictEqual', '!=='],
  ['notDeepEqual', '!=='],
]);

function assertionOperator(callee: TSESTree.Node): string | undefined {
  return callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier
    ? ASSERTION_OPERATORS.get(callee.property.name)
    : undefined;
}

/** The status a matcher compares the asserted value with:
 *  `expect(res.status).toBe(200)`. Only a number, so `expect(res.ok).toBe(false)`
 *  is left to the plain assertion, and `.not.toBe(200)` is not a matcher. A soft
 *  assertion lets the test go on to the parse, so it checks nothing. */
function matcherStatus(assertion: TSESTree.CallExpression): number | undefined {
  const { callee, parent: matcher } = assertion;

  if (
    (callee.type === AST_NODE_TYPES.MemberExpression &&
      callee.property.type === AST_NODE_TYPES.Identifier &&
      callee.property.name === 'soft') ||
    matcher.type !== AST_NODE_TYPES.MemberExpression ||
    matcher.object !== assertion ||
    assertionOperator(matcher) !== '===' ||
    matcher.parent.type !== AST_NODE_TYPES.CallExpression
  ) {
    return undefined;
  }

  const expected = matcher.parent.arguments[0];
  const value = expected === undefined ? undefined : literalValue(expected);

  return typeof value === 'number' ? value : undefined;
}

/** What an assertion call establishes about the response. */
function assertionCheck(
  parent: TSESTree.CallExpression,
  child: TSESTree.Node,
  check: ICheck
): ICheck | null {
  // The read was already compared on the way up: `assert(res.status === 200)`.
  if (check.compared) {
    return check;
  }

  const operator = assertionOperator(parent.callee);

  if (operator === undefined) {
    const status = matcherStatus(parent);

    if (status !== undefined) {
      return { ...check, compared: true, polarity: statusPolarity('===', status) };
    }

    // A truthiness assertion. Fine for `res.ok`, which IS the verdict; the
    // caller forces `compared` for that property.
    return check;
  }

  // `assert.equal(res.status, 200)`: the other argument is the comparison.
  const other = parent.arguments.find((arg) => arg !== child);
  const value = other === undefined ? undefined : literalValue(other);

  if (typeof value === 'boolean') {
    return {
      ...check,
      compared: true,
      polarity: booleanPolarity(operator, value),
    };
  }

  return typeof value === 'number'
    ? { ...check, compared: true, polarity: statusPolarity(operator, value) }
    : check;
}

function terminalCheck(
  parent: TSESTree.Node,
  child: TSESTree.Node,
  state: IClimbState
): ICheck | null {
  const check = { owner: parent, ...state };

  switch (parent.type) {
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return parent.test === child ? check : null;

    case AST_NODE_TYPES.SwitchStatement:
      return parent.discriminant === child
        ? { ...check, compared: true, polarity: 'opaque' }
        : null;

    // An assertion settles a status only when it COMPARES it.
    // `assert.equal(res.status, 200)` does; `assert.ok(res.status)` asserts a
    // number is truthy, which every response that arrived satisfies. Arity
    // cannot tell them apart (`assert.ok(res.status, 'message')` also has two
    // arguments), so the comparison is read from the assertion's own name.
    case AST_NODE_TYPES.CallExpression:
      return isAssertionCallee(parent.callee) && parent.callee !== child
        ? assertionCheck(parent, child, check)
        : null;

    default:
      return null;
  }
}

/** One step through an operator that merely reshapes the condition. Returns
 *  the resolved check when the operator IS the guard (`res.ok && parse`),
 *  'stop' when the read cannot be a condition, 'continue' otherwise. */
function combinatorStep(
  parent: TSESTree.Node,
  child: TSESTree.Node,
  state: IClimbState,
  parse: TSESTree.Node
): ICheck | 'continue' | 'stop' {
  switch (parent.type) {
    case AST_NODE_TYPES.UnaryExpression:
      // `typeof res.status === 'number'` inspects the TYPE, which is 'number'
      // for 500 exactly as for 200. That is not a check.
      if (parent.operator === 'typeof') {
        return 'stop';
      }

      if (parent.operator === '!') {
        state.polarity =
          state.polarity === 'positive' ? 'negative' : 'positive';
      }

      return 'continue';

    case AST_NODE_TYPES.BinaryExpression: {
      if (!COMPARISONS.has(parent.operator)) {
        return 'stop';
      }

      const readIsLeft = parent.left === child;
      const polarity = comparisonPolarity(parent, readIsLeft);
      const status = literalValue(readIsLeft ? parent.right : parent.left);

      // A comparison with a boolean keeps what the inner one established.
      if (typeof status === 'number') {
        const operator = readIsLeft ? parent.operator : mirror(parent.operator);
        state.isolatesFailure = separatesFailures(operator, status);
      }

      state.compared = true;
      // A comparison replaces whatever the walk carried: `res.status >= 400`
      // says failure regardless of how the read got here.
      state.polarity = polarity;

      return polarity === 'opaque' ? 'stop' : 'continue';
    }

    case AST_NODE_TYPES.LogicalExpression:
      if (parent.operator === '&&') {
        state.underAnd = true;
      }

      if (parent.operator === '||') {
        state.underOr = true;
      }

      // `res.ok && res.json()`: the parse is the right operand, so it runs
      // only when the check passed. That is a guard, not just a read. Only
      // when the parse is actually THERE, though: in `if (a || !res.ok)` the
      // operator is part of a larger test, and the walk must go on to the
      // `if` rather than stopping at an operand the parse is nowhere near.
      return parent.left === child && contains(parent.right, parse)
        ? { owner: parent, ...state }
        : 'continue';

    case AST_NODE_TYPES.ChainExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
      return 'continue';

    default:
      return 'stop';
  }
}

/** Walk from a read up to whatever consumes it as a condition, recording what
 *  happened on the way. Returns null when the read is not part of a test at
 *  all: `metrics.observe(res.status)` reads the status and still parses an
 *  error body as data. */
function climb(read: TSESTree.Node, parse: TSESTree.Node): ICheck | null {
  const state: IClimbState = {
    polarity: 'positive',
    compared: false,
    underAnd: false,
    underOr: false,
    isolatesFailure: true,
  };
  let child: TSESTree.Node = read;
  let parent: TSESTree.Node | undefined = read.parent;

  while (parent !== undefined) {
    if (TERMINAL_TYPES.has(parent.type)) {
      return terminalCheck(parent, child, state);
    }

    const step = combinatorStep(parent, child, state, parse);

    if (step === 'stop') {
      return null;
    }

    if (step !== 'continue') {
      return step;
    }

    child = parent;
    parent = parent.parent;
  }

  return null;
}

function contains(outer: TSESTree.Node, inner: TSESTree.Node): boolean {
  return outer.range[0] <= inner.range[0] && outer.range[1] >= inner.range[1];
}

const LOOP_TYPES = new Set<string>([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** True when control cannot fall out of this statement. A guard clause has to
 *  LEAVE: `if (res.ok) { metrics.hit(); }` inspects the response and then
 *  parses the error body anyway. */
function alwaysExits(node: TSESTree.Node): boolean {
  if (
    node.type === AST_NODE_TYPES.ReturnStatement ||
    node.type === AST_NODE_TYPES.ThrowStatement
  ) {
    return true;
  }

  return (
    node.type === AST_NODE_TYPES.BlockStatement &&
    node.body.some((stmt) => alwaysExits(stmt))
  );
}

/** The block a check's statement sits in. A guard only governs code that
 *  follows it in the same scope: a `throw` inside `if (preview) { ... }` says
 *  nothing about a parse after that block, and a check inside a nested function
 *  says nothing about the caller's response. */
function scopeOfCheck(node: TSESTree.Node): TSESTree.Node {
  let current: TSESTree.Node = node;

  // Program has no parent, so the walk already stops there. A declaration is a
  // statement of its block too: `const note = res.ok ? '' : 'failed';`.
  while (
    current.parent !== undefined &&
    current.type !== AST_NODE_TYPES.VariableDeclaration &&
    !current.type.endsWith('Statement')
  ) {
    current = current.parent;
  }

  return current.parent ?? current;
}

function isSuccessCase(arm: TSESTree.SwitchCase): boolean {
  // A `default:` arm has no test, and it is where the error cases land.
  if (arm.test === null) {
    return false;
  }

  const value = literalValue(arm.test);

  return typeof value === 'number' && value >= 200 && value < 300;
}

/** `switch (res.status) { case 200: return res.json(); }` is a real check,
 *  but only when every code that REACHES the body is a success code.
 *  `case 500: case 200: return res.json();` falls through from 500 into the
 *  same statements, so the arm the parse sits in is not the whole story. */
function switchArmProtects(
  owner: TSESTree.SwitchStatement,
  parse: TSESTree.Node
): boolean {
  const index = owner.cases.findIndex((arm) => contains(arm, parse));
  const own = owner.cases[index];

  if (own === undefined || !isSuccessCase(own)) {
    return false;
  }

  // Walk back over the empty arms stacked above this one; each is another
  // entry point into the same body.
  for (let i = index - 1; i >= 0; i -= 1) {
    const arm = owner.cases[i];

    if (arm === undefined || arm.consequent.length > 0) {
      break;
    }

    if (!isSuccessCase(arm)) {
      return false;
    }
  }

  return true;
}

/** True when the parse sits in a branch this check permits. */
function branchProtects(check: ICheck, parse: TSESTree.Node): boolean {
  const { owner } = check;

  if (owner.type === AST_NODE_TYPES.SwitchStatement) {
    return switchArmProtects(owner, parse);
  }

  if (owner.type === AST_NODE_TYPES.LogicalExpression) {
    if (!contains(owner.right, parse)) {
      return false;
    }

    // `&&` runs the right side when the test HOLDS, `||` when it fails. So
    // `res.ok && res.json()` is a guard and `res.ok || res.json()` is the
    // same parse on exactly the error path.
    if (owner.operator === '&&') {
      return check.polarity === 'positive';
    }

    return owner.operator === '||' && check.polarity === 'negative';
  }

  if (
    owner.type === AST_NODE_TYPES.WhileStatement ||
    owner.type === AST_NODE_TYPES.DoWhileStatement
  ) {
    return contains(owner.body, parse) && entersOnSuccess(check);
  }

  if (
    owner.type !== AST_NODE_TYPES.ConditionalExpression &&
    owner.type !== AST_NODE_TYPES.IfStatement
  ) {
    return false;
  }

  if (contains(owner.consequent, parse)) {
    return entersOnSuccess(check);
  }

  return (
    owner.alternate !== null &&
    contains(owner.alternate, parse) &&
    skipsOnSuccess(check)
  );
}

/** True when reaching the THEN side proves the response was good.
 *
 * It has to be the whole test. In `if (res.ok || force)` the branch is entered
 * for a failed response whenever `force` is set, so a check that is only one
 * operand of an `||` proves nothing there. */
function entersOnSuccess(check: ICheck): boolean {
  return check.polarity === 'positive' && !check.underOr;
}

/** True when reaching the ELSE side proves the response was good. Mirror image:
 *  `if (!res.ok && enabled)` falls to the else branch for a failed response
 *  whenever `enabled` is false. */
function skipsOnSuccess(check: ICheck): boolean {
  return check.polarity === 'negative' && !check.underAnd;
}

/** True when the check leaves (throw or return) before the parse is reached,
 *  from a scope that encloses it. */
function guardProtects(check: ICheck, parse: TSESTree.Node): boolean {
  const { owner } = check;

  // Execution continued past the assertion, so it held. `assert(res.ok ||
  // force)` can hold with the response bad, which is why this asks the same
  // question the then-branch does.
  if (owner.type === AST_NODE_TYPES.CallExpression) {
    return (
      entersOnSuccess(check) &&
      owner.range[1] <= parse.range[0] &&
      contains(scopeOfCheck(owner), parse)
    );
  }

  if (owner.type !== AST_NODE_TYPES.IfStatement) {
    return false;
  }

  if (
    owner.range[1] > parse.range[0] ||
    !contains(scopeOfCheck(owner), parse)
  ) {
    return false;
  }

  // Falling PAST an exiting then-branch means the test was false. With `&&`
  // the test can be false while the response is bad, so that operand form
  // proves nothing here, but `||` is fine, since false means every operand
  // was false.
  if (alwaysExits(owner.consequent)) {
    return skipsOnSuccess(check);
  }

  // The else-branch exits, so reaching the parse means the then-branch RAN and
  // the test was true. Mirror image: `||` can be true with the response bad.
  return (
    owner.alternate !== null &&
    alwaysExits(owner.alternate) &&
    entersOnSuccess(check)
  );
}

/** A `.then` chain whose last callback always throws: it can reject, but it
 *  never yields a value. */
function alwaysRejects(node: TSESTree.Expression, keys: VisitorKeys): boolean {
  const chain = node.type === AST_NODE_TYPES.AwaitExpression ? node.argument : node;

  if (
    chain.type !== AST_NODE_TYPES.CallExpression ||
    chain.arguments.length !== 1 ||
    chain.callee.type !== AST_NODE_TYPES.MemberExpression ||
    chain.callee.property.type !== AST_NODE_TYPES.Identifier ||
    chain.callee.property.name !== 'then'
  ) {
    return false;
  }

  const callback = chain.arguments[0];

  return (
    (callback?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      callback?.type === AST_NODE_TYPES.FunctionExpression) &&
    callback.body?.type === AST_NODE_TYPES.BlockStatement &&
    callback.body.body.at(-1)?.type === AST_NODE_TYPES.ThrowStatement &&
    !leaksOut(callback.body, keys)
  );
}

/** True when a `break` or `continue` lands outside `root`, so the code there runs on. */
function jumpsOut(
  node: TSESTree.BreakStatement | TSESTree.ContinueStatement,
  root: TSESTree.Node
): boolean {
  const { label } = node;

  for (
    let current: TSESTree.Node | undefined = node.parent;
    current !== undefined && current !== root.parent;
    current = current.parent
  ) {
    const isTarget = label
      ? current.type === AST_NODE_TYPES.LabeledStatement &&
        current.label.name === label.name
      : LOOP_TYPES.has(current.type) ||
        (node.type === AST_NODE_TYPES.BreakStatement &&
          current.type === AST_NODE_TYPES.SwitchStatement);

    if (isTarget) {
      return false;
    }
  }

  return true;
}

/** True when this statement lets what it has read get past it: a `return` or
 *  `yield` with a value in its function, or a jump to code outside it. */
function leaksOut(root: TSESTree.Node, keys: VisitorKeys): boolean {
  const owner =
    root.parent !== undefined && isFunctionNode(root.parent)
      ? root.parent
      : enclosingFunction(root);

  return walkSome(root, keys, (node) => {
    switch (node.type) {
      case AST_NODE_TYPES.ReturnStatement:
        return (
          Boolean(node.argument) &&
          enclosingFunction(node) === owner &&
          !alwaysRejects(node.argument as TSESTree.Expression, keys)
        );
      case AST_NODE_TYPES.YieldExpression:
        return Boolean(node.argument) && enclosingFunction(node) === owner;
      case AST_NODE_TYPES.BreakStatement:
      case AST_NODE_TYPES.ContinueStatement:
        return jumpsOut(node, root);
      default:
        return false;
    }
  });
}

/** True when this statement leaves by `throw`, a bare `return`, or a rejection. */
function givesUp(node: TSESTree.Node | undefined, keys: VisitorKeys): boolean {
  switch (node?.type) {
    case AST_NODE_TYPES.ThrowStatement:
      return true;
    case AST_NODE_TYPES.ReturnStatement:
      return !node.argument || alwaysRejects(node.argument, keys);
    case AST_NODE_TYPES.BlockStatement:
      return givesUp(node.body.at(-1), keys);
    default:
      return false;
  }
}

/** Tells whether the code from a statement on is a dead end: it gives up, and
 *  nothing in it leaks out. Answers are kept for the file. */
function deadEnds(keys: VisitorKeys) {
  const branches = new WeakMap<TSESTree.Node, boolean>();
  // Where the last statement of a block that leaks out starts.
  const lastLeaks = new WeakMap<TSESTree.Node, number>();

  return {
    branch(node: TSESTree.Statement): boolean {
      let dead = branches.get(node);

      if (dead === undefined) {
        dead = givesUp(node, keys) && !leaksOut(node, keys);
        branches.set(node, dead);
      }

      return dead;
    },

    /** The statements that follow `after` in its block. */
    rest(
      block: TSESTree.BlockStatement | TSESTree.Program,
      after: TSESTree.Node
    ): boolean {
      let lastLeak = lastLeaks.get(block);

      if (lastLeak === undefined) {
        lastLeak =
          [...block.body].reverse().find((stmt) => leaksOut(stmt, keys))
            ?.range[0] ?? -1;
        lastLeaks.set(block, lastLeak);
      }

      return lastLeak <= after.range[0] && givesUp(block.body.at(-1), keys);
    },
  };
}

/** True when `parse` reads the body where the response is known to have failed,
 *  on a path that can only report the failure. The check has to be the whole
 *  test: one operand of `&&` or `||` does not settle which response gets here. */
function readsFailureOnly(
  check: ICheck,
  parse: TSESTree.Node,
  dead: ReturnType<typeof deadEnds>
): boolean {
  const { owner } = check;

  if (
    owner.type !== AST_NODE_TYPES.IfStatement ||
    !check.compared ||
    !check.isolatesFailure ||
    check.underAnd ||
    check.underOr
  ) {
    return false;
  }

  if (contains(owner.consequent, parse)) {
    return check.polarity === 'negative' && dead.branch(owner.consequent);
  }

  if (check.polarity !== 'positive') {
    return false;
  }

  if (owner.alternate !== null && contains(owner.alternate, parse)) {
    return dead.branch(owner.alternate);
  }

  // Past a success branch that always leaves, only failed responses remain.
  const block = owner.parent;

  return (
    (block.type === AST_NODE_TYPES.BlockStatement ||
      block.type === AST_NODE_TYPES.Program) &&
    owner.range[1] <= parse.range[0] &&
    contains(block, parse) &&
    alwaysExits(owner.consequent) &&
    dead.rest(block, owner)
  );
}

/** True when this check actually protects `parse`.
 *
 * Two shapes qualify, and merely reading the response is neither of them:
 *
 *   the parse sits in the branch the check permits
 *     `if (res.ok) { return res.json(); }`   `res.ok ? res.json() : null`
 *
 *   the check leaves before the parse is reached
 *     `if (!res.ok) { throw ... } return res.json();`
 */
function protects(check: ICheck, parse: TSESTree.Node): boolean {
  // `res.status` is a number, truthy for every response that arrived. Only a
  // comparison of it says anything about success.
  if (!check.compared) {
    return false;
  }

  return branchProtects(check, parse) || guardProtects(check, parse);
}

/** Names bound directly from the response, mapped to the read they hold:
 *  `const ok = res.ok` is checkable as `ok`, while `const code = res.status`
 *  still has to be compared. */
function statusAliases(
  root: TSESTree.Node,
  keys: VisitorKeys,
  name: string
): Map<string, TSESTree.MemberExpression> {
  const aliases = new Map<string, TSESTree.MemberExpression>();

  walkSome(root, keys, (node) => {
    if (
      node.type === AST_NODE_TYPES.VariableDeclarator &&
      node.id.type === AST_NODE_TYPES.Identifier &&
      node.init !== null &&
      propReadOn(node.init, name, OK_PROPS)
    ) {
      aliases.set(node.id.name, node.init);
    }

    return false;
  });

  return aliases;
}

/** The read of the response behind a checked node: the node itself, or what its
 *  alias was bound to. Undefined when the node checks nothing. */
function checkedRead(
  node: TSESTree.Node,
  name: string,
  aliases: Map<string, TSESTree.MemberExpression>
): TSESTree.MemberExpression | undefined {
  if (propReadOn(node, name, OK_PROPS)) {
    return node;
  }

  return node.type === AST_NODE_TYPES.Identifier
    ? aliases.get(node.name)
    : undefined;
}

/** True for a response that is never assigned again, so a check of it still
 *  describes the one that is parsed. `id` has to be its only definition: a second
 *  `var` of the name, or a `var` that writes to a catch parameter, assigns it with
 *  an initializer too. */
function isAssignedOnce(
  id: TSESTree.Identifier,
  response: TSESLint.Scope.Variable | null
): boolean {
  return (
    response !== null &&
    response.defs.length === 1 &&
    response.defs[0]?.name === id &&
    !response.references.some(
      (reference) => reference.isWrite() && reference.init !== true
    )
  );
}

/** True when some check in `root` protects this parse. `settled`: the response is
 *  assigned once, which a parse on the failure path needs. */
function isProtected(
  root: TSESTree.Node,
  keys: VisitorKeys,
  name: string,
  aliases: Map<string, TSESTree.MemberExpression>,
  parse: TSESTree.MemberExpression,
  dead: ReturnType<typeof deadEnds>,
  settled: boolean
): boolean {
  return walkSome(root, keys, (node) => {
    const read = checkedRead(node, name, aliases);

    if (read === undefined) {
      return false;
    }

    const check = climb(node, parse);

    if (check === null) {
      return false;
    }

    // `ok` is itself the verdict; `status` has to be compared to become one.
    const verdict = propReadOn(read, name, OK_PROP)
      ? { ...check, compared: true }
      : check;

    // An alias may be assigned again as well, so a failure is read off the
    // response itself.
    return (
      protects(verdict, parse) ||
      (settled && read === node && readsFailureOnly(verdict, parse, dead))
    );
  });
}

/** A value a handler can give back without failing: no call, so no rejection. */
const PLAIN_VALUES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.Literal,
  AST_NODE_TYPES.Identifier,
  AST_NODE_TYPES.ObjectExpression,
  AST_NODE_TYPES.ArrayExpression,
]);

/** Statements that take a handler's path away from the code after it. */
const LEAVES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ThrowStatement,
  AST_NODE_TYPES.ReturnStatement,
  AST_NODE_TYPES.BreakStatement,
  AST_NODE_TYPES.ContinueStatement,
]);

/** True for an inline `.catch` handler that settles with a value. A handler named
 *  elsewhere may well throw, so it is not one. */
function givesValue(
  handler: TSESTree.Node | undefined,
  keys: VisitorKeys
): boolean {
  if (handler === undefined || !isFunctionNode(handler)) {
    return false;
  }

  const { body } = handler;

  if (body.type !== AST_NODE_TYPES.BlockStatement) {
    return PLAIN_VALUES.has(unwrapTypeWrappers(body).type);
  }

  return !walkSome(
    body,
    keys,
    (node) =>
      node.type === AST_NODE_TYPES.ThrowStatement ||
      (node.type === AST_NODE_TYPES.ReturnStatement &&
        !!node.argument &&
        !PLAIN_VALUES.has(unwrapTypeWrappers(node.argument).type))
  );
}

/** True when a body that is not JSON cannot keep the code from going on: the call
 *  has its own `.catch` that settles with a value, or its statement is all a
 *  `try` holds whose `catch` and `finally` do not leave. A parse returned from
 *  the function hands the body on, fallback or not. */
function fallsBack(
  parse: TSESTree.MemberExpression,
  keys: VisitorKeys
): boolean {
  const call = parse.parent;

  if (call.type !== AST_NODE_TYPES.CallExpression || call.callee !== parse) {
    return false;
  }

  const caught =
    call.parent.type === AST_NODE_TYPES.MemberExpression &&
    call.parent.object === call &&
    call.parent.property.type === AST_NODE_TYPES.Identifier &&
    call.parent.property.name === 'catch' &&
    call.parent.parent.type === AST_NODE_TYPES.CallExpression;

  if (
    caught &&
    !givesValue(
      (call.parent.parent as TSESTree.CallExpression).arguments[0],
      keys
    )
  ) {
    return false;
  }

  let current: TSESTree.Node = caught ? call.parent.parent! : call;

  while (current.parent !== undefined) {
    const parent: TSESTree.Node = current.parent;

    if (
      parent.type === AST_NODE_TYPES.ReturnStatement ||
      parent.type === AST_NODE_TYPES.YieldExpression ||
      (parent.type === AST_NODE_TYPES.ArrowFunctionExpression &&
        parent.body === current)
    ) {
      return false;
    }

    if (
      parent.type === AST_NODE_TYPES.BlockStatement ||
      parent.type === AST_NODE_TYPES.Program
    ) {
      const { parent: owner } = parent;

      return (
        caught ||
        (parent.body.length === 1 &&
          owner?.type === AST_NODE_TYPES.TryStatement &&
          owner.block === parent &&
          !!owner.handler &&
          ![owner.handler.body, owner.finalizer].some(
            (block) =>
              block && walkSome(block, keys, (node) => LEAVES.has(node.type))
          ))
      );
    }

    current = parent;
  }

  return caught;
}

/** The `if`s that tell every failed response from every good one. Only a read of
 *  the response's own binding counts. */
function ifsTellingFailureApart(
  response: TSESLint.Scope.Variable,
  parse: TSESTree.Node
): Set<TSESTree.Node> {
  const found = new Set<TSESTree.Node>();

  for (const { identifier } of response.references) {
    const node = (identifier as TSESTree.Identifier).parent;

    if (!propReadOn(node, response.name, OK_PROPS)) {
      continue;
    }

    const check = climb(node, parse);

    if (
      check !== null &&
      check.owner.type === AST_NODE_TYPES.IfStatement &&
      (check.compared || propReadOn(node, response.name, OK_PROP)) &&
      check.polarity !== 'opaque' &&
      check.isolatesFailure &&
      !check.underAnd &&
      !check.underOr
    ) {
      found.add(check.owner);
    }
  }

  return found;
}

/** True for a test that lets only named status codes in:
 *  `res.status === 416 || res.status === 404`. */
function namesStatusCodes(test: TSESTree.Node, name: string): boolean {
  if (test.type === AST_NODE_TYPES.LogicalExpression) {
    return (
      test.operator === '||' &&
      namesStatusCodes(test.left, name) &&
      namesStatusCodes(test.right, name)
    );
  }

  return (
    test.type === AST_NODE_TYPES.BinaryExpression &&
    test.operator === '===' &&
    propReadOn(test.left, name, 'status') &&
    typeof literalValue(test.right) === 'number'
  );
}

/** Statements that run on into the one after them, unless they throw. */
const RUNS_ON: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ExpressionStatement,
  AST_NODE_TYPES.VariableDeclaration,
  AST_NODE_TYPES.TryStatement,
]);

/** True when the response's status is asked for on the way `parse` takes, within
 *  its function: the parse is in a branch of one of `ifs`, or in the branch of an
 *  `if` for named status codes, or one of `ifs` stands before it, or is the very
 *  next statement. A check further down may never be reached. */
function asksOnTheWay(
  parse: TSESTree.Node,
  ifs: Set<TSESTree.Node>,
  name: string
): boolean {
  // Only the parse's own statement, or the `try` that holds nothing else, runs
  // on into the statement after it, unless it throws on the fallback value.
  let ownStatement = true;

  for (
    let current: TSESTree.Node = parse;
    current.parent !== undefined && !isFunctionNode(current);
    current = current.parent
  ) {
    const parent: TSESTree.Node = current.parent;

    if (parent.type === AST_NODE_TYPES.IfStatement && current !== parent.test) {
      if (
        ifs.has(parent) ||
        (current === parent.consequent && namesStatusCodes(parent.test, name))
      ) {
        return true;
      }
    }

    if (
      parent.type === AST_NODE_TYPES.BlockStatement ||
      parent.type === AST_NODE_TYPES.Program ||
      parent.type === AST_NODE_TYPES.SwitchCase
    ) {
      const statements: TSESTree.Node[] =
        parent.type === AST_NODE_TYPES.SwitchCase
          ? parent.consequent
          : parent.body;
      const index = statements.indexOf(current);
      const next = statements[index + 1];

      if (
        statements.slice(0, index).some((statement) => ifs.has(statement)) ||
        (ownStatement &&
          RUNS_ON.has(current.type) &&
          next !== undefined &&
          ifs.has(next))
      ) {
        return true;
      }

      ownStatement &&=
        statements.length === 1 &&
        parent.parent?.type === AST_NODE_TYPES.TryStatement &&
        parent.parent.block === parent;
    }
  }

  return false;
}

/** Where to look: the nearest enclosing block or function body. */
function scopeOf(node: TSESTree.Node): TSESTree.Node {
  let current: TSESTree.Node | undefined = node.parent;

  while (current !== undefined) {
    if (
      current.type === AST_NODE_TYPES.BlockStatement ||
      current.type === AST_NODE_TYPES.Program
    ) {
      return current;
    }

    current = current.parent;
  }

  return node;
}

/** Strip the `await` wrapper so `(await fetch(url)).json()` and
 *  `fetch(url).json()` reach the same branch. */
function skipAwait(node: TSESTree.Node | undefined): TSESTree.Node | undefined {
  return node?.type === AST_NODE_TYPES.AwaitExpression ? node.parent : node;
}

/** The response identifier a `.then(res => ...)` callback binds, or null. */
function thenCallbackParam(node: TSESTree.Node): {
  id: TSESTree.Identifier;
  body: TSESTree.Node;
} | null {
  if (
    node.type !== AST_NODE_TYPES.MemberExpression ||
    node.computed ||
    node.property.type !== AST_NODE_TYPES.Identifier ||
    node.property.name !== 'then' ||
    node.parent.type !== AST_NODE_TYPES.CallExpression
  ) {
    return null;
  }

  const callback = node.parent.arguments[0];

  if (
    callback === undefined ||
    (callback.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
      callback.type !== AST_NODE_TYPES.FunctionExpression)
  ) {
    return null;
  }

  const param = callback.params[0];

  return param?.type === AST_NODE_TYPES.Identifier
    ? { id: param, body: callback.body }
    : null;
}

export const fetchMustCheckOkRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a fetch response to be checked with `.ok` or a status comparison before `.json()` parses its body.',
    },
    schema: [optionSchema],
    messages: {
      missingOkCheck:
        '`fetch` resolves on 4xx/5xx too, so `.json()` here can parse an error body as data. Check `response.ok` (or compare the status) and leave early before reading the body.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const configured =
      options.fetchCallees === undefined && options.fetchFunctions === undefined
        ? ['fetch']
        : [...(options.fetchCallees ?? []), ...(options.fetchFunctions ?? [])];
    const fetchCallees = normalizeFetchCallees(configured);
    const keys: VisitorKeys = context.sourceCode.visitorKeys;

    const dead = deadEnds(keys);

    function reportUnprotected(
      root: TSESTree.Node,
      id: TSESTree.Identifier
    ): void {
      const { name } = id;
      const aliases = statusAliases(root, keys, name);
      const response = variableOf(id, context.sourceCode);
      const settled = isAssignedOnce(id, response);

      // Found once for the binding, then each parse is held against them.
      let ifs: Set<TSESTree.Node> | undefined;

      for (const read of findJsonReads(root, keys, name)) {
        if (
          !isProtected(root, keys, name, aliases, read, dead, settled) &&
          !(
            settled &&
            fallsBack(read, keys) &&
            asksOnTheWay(
              read,
              (ifs ??= ifsTellingFailureApart(response!, read)),
              name
            )
          )
        ) {
          context.report({ node: read, messageId: 'missingOkCheck' });
        }
      }
    }

    return {
      CallExpression(node): void {
        if (matchFetchCallee(node, fetchCallees, context.sourceCode) === undefined) {
          return;
        }

        const parent = skipAwait(node.parent);

        if (parent === undefined) {
          return;
        }

        // `fetch(url).json()` / `(await fetch(url)).json()`: the response is
        // never bound, so no check can exist anywhere.
        if (
          parent.type === AST_NODE_TYPES.MemberExpression &&
          !parent.computed &&
          parent.property.type === AST_NODE_TYPES.Identifier &&
          parent.property.name === 'json'
        ) {
          context.report({ node: parent, messageId: 'missingOkCheck' });

          return;
        }

        // `fetch(url).then(res => res.json())`: the callback parameter is the
        // response, and the callback body is the scope it lives in.
        const callback = thenCallbackParam(parent);

        if (callback !== null) {
          reportUnprotected(callback.body, callback.id);

          return;
        }

        // `const res = await fetch(url); ... res.json()`: the common shape.
        if (
          parent.type !== AST_NODE_TYPES.VariableDeclarator ||
          parent.id.type !== AST_NODE_TYPES.Identifier
        ) {
          return;
        }

        reportUnprotected(scopeOf(parent), parent.id);
      },
    };
  },
});
