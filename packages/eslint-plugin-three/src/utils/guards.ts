import { AST_NODE_TYPES, isFunctionNode, type TSESTree } from '@noctcore/eslint-utils';

import { chainKey, logicalParent, unwrap } from './ast';

/**
 * True when a statement always leaves the function: `return`, or a block whose
 * last statement does (`{ cleanup(); return; }`, `{ { return; } }`).
 */
function returns(statement: TSESTree.Statement): boolean {
  if (statement.type === AST_NODE_TYPES.ReturnStatement) return true;
  if (statement.type !== AST_NODE_TYPES.BlockStatement) return false;
  const last = statement.body[statement.body.length - 1];
  return last !== undefined && returns(last);
}

/**
 * Adds the tests of the early returns `statement` holds: its own when it is an
 * `if` that returns, and those of a bare block (`{ if (done) return; }`), whose
 * statements run in order like the ones around it.
 */
function collectEarlyReturns(statement: TSESTree.Statement, tests: TSESTree.Expression[]): void {
  if (statement.type === AST_NODE_TYPES.IfStatement) {
    if (returns(statement.consequent)) tests.push(statement.test);
    return;
  }
  if (statement.type === AST_NODE_TYPES.BlockStatement) {
    for (const inner of statement.body) collectEarlyReturns(inner, tests);
  }
}

/**
 * The tests of the early returns that run before `node` in its own function:
 * `if (done) return;` written above it in the same block or an enclosing one,
 * directly or inside a bare block. The search stops at the nearest function.
 */
export function earlyReturnTests(node: TSESTree.Node): TSESTree.Expression[] {
  const tests: TSESTree.Expression[] = [];
  let child: TSESTree.Node = node;
  for (let current = node.parent; current != null; current = current.parent) {
    if (current.type === AST_NODE_TYPES.BlockStatement) {
      for (const statement of current.body) {
        if (statement === child) break;
        collectEarlyReturns(statement, tests);
      }
    }
    if (isFunctionNode(current)) break;
    child = current;
  }
  return tests;
}

function isNullish(node: TSESTree.Node): boolean {
  const inner = unwrap(node);
  return (
    (inner.type === AST_NODE_TYPES.Literal && inner.value === null) ||
    (inner.type === AST_NODE_TYPES.Identifier && inner.name === 'undefined')
  );
}

/** True for the string literal `'undefined'`. */
function isUndefinedString(node: TSESTree.Node): boolean {
  const inner = unwrap(node);
  return inner.type === AST_NODE_TYPES.Literal && inner.value === 'undefined';
}

/** The operand of `typeof x`, else null. */
function typeofOperand(node: TSESTree.Node): TSESTree.Node | null {
  const inner = unwrap(node);
  return inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === 'typeof' ? inner.argument : null;
}

/**
 * The expression a comparison tests for being unset: `t` in `t == null`,
 * `undefined !== t` and `typeof t === 'undefined'`, else null.
 */
function comparedOperand(left: TSESTree.Node, right: TSESTree.Node): TSESTree.Node | null {
  if (isNullish(right)) return left;
  if (isNullish(left)) return right;
  if (isUndefinedString(right)) return typeofOperand(left);
  if (isUndefinedString(left)) return typeofOperand(right);
  return null;
}

/**
 * `'set'` / `'unset'` for `t == null`, `t !== undefined`,
 * `typeof t === 'undefined'` and the like on `target`, else null.
 */
function comparison(node: TSESTree.Node, target: string): 'set' | 'unset' | null {
  if (node.type !== AST_NODE_TYPES.BinaryExpression) return null;
  const { left, right, operator } = node;
  const other = comparedOperand(left, right);
  if (other === null || chainKey(other) !== target) return null;
  if (operator === '==' || operator === '===') return 'unset';
  if (operator === '!=' || operator === '!==') return 'set';
  return null;
}

/** True when `test` is true only while `target` is unset (`!t`, `t === null`, `!t && ready`). */
export function onlyWhenUnset(test: TSESTree.Node, target: string): boolean {
  const node = unwrap(test);
  if (node.type === AST_NODE_TYPES.UnaryExpression && node.operator === '!') {
    return firesWhenSet(node.argument, target);
  }
  if (node.type === AST_NODE_TYPES.LogicalExpression) {
    if (node.operator === '&&') return onlyWhenUnset(node.left, target) || onlyWhenUnset(node.right, target);
    if (node.operator === '||') return onlyWhenUnset(node.left, target) && onlyWhenUnset(node.right, target);
    return false;
  }
  return comparison(node, target) === 'unset';
}

/** True when `test` is true whenever `target` is set (`t`, `t != null`, `t || paused`). */
export function firesWhenSet(test: TSESTree.Node, target: string): boolean {
  const node = unwrap(test);
  if (chainKey(node) === target) return true;
  if (node.type === AST_NODE_TYPES.UnaryExpression && node.operator === '!') {
    return onlyWhenUnset(node.argument, target);
  }
  if (node.type === AST_NODE_TYPES.LogicalExpression) {
    if (node.operator === '||') return firesWhenSet(node.left, target) || firesWhenSet(node.right, target);
    if (node.operator === '&&') return firesWhenSet(node.left, target) && firesWhenSet(node.right, target);
    return false;
  }
  return comparison(node, target) === 'set';
}

/** True when `node` sits in a branch of `statement` that runs only while `target` is unset. */
function inUnsetBranch(statement: TSESTree.IfStatement, node: TSESTree.Node, target: string): boolean {
  const within = (branch: TSESTree.Node | null): boolean =>
    branch !== null && node.range[0] >= branch.range[0] && node.range[1] <= branch.range[1];
  if (within(statement.consequent)) return onlyWhenUnset(statement.test, target);
  if (within(statement.alternate)) return firesWhenSet(statement.test, target);
  return false;
}

/**
 * The target `node` is stored into by a guarded, once-only initialisation: the
 * key of the identifier or member chain, `''` when the target has no key
 * (`cache[i] ??= ...`), or null when `node` is not such a value. See
 * `isLazyInit` for the shapes.
 */
function lazyTarget(node: TSESTree.Node): { key: string; write: TSESTree.Node } | null {
  const { parent, child } = logicalParent(node);
  if (parent.type === AST_NODE_TYPES.LogicalExpression && parent.operator !== '&&' && parent.right === child) {
    const read = chainKey(parent.left);
    const assignment = logicalParent(parent).parent;
    const stored =
      read !== null &&
      assignment.type === AST_NODE_TYPES.AssignmentExpression &&
      assignment.operator === '=' &&
      chainKey(assignment.left) === read;
    return stored ? { key: read, write: assignment } : null;
  }
  if (parent.type !== AST_NODE_TYPES.AssignmentExpression || parent.right !== child) return null;
  const target = chainKey(parent.left);
  if (parent.operator === '??=' || parent.operator === '||=') return { key: target ?? '', write: parent };
  if (parent.operator !== '=' || target === null) return null;
  for (let current: TSESTree.Node | undefined = parent.parent; current != null; current = current.parent) {
    if (isFunctionNode(current)) break;
    if (current.type === AST_NODE_TYPES.IfStatement && inUnsetBranch(current, parent, target)) {
      return { key: target, write: parent };
    }
  }
  return earlyReturnTests(parent).some((test) => firesWhenSet(test, target)) ? { key: target, write: parent } : null;
}

/** True when `assignment` creates its target once (`if (!x) x = {}`, `x ??= {}`, `x = x ?? {}`). */
function createsOnce(assignment: TSESTree.AssignmentExpression): boolean {
  const right = unwrap(assignment.right);
  const value = right.type === AST_NODE_TYPES.LogicalExpression && right.operator !== '&&' ? right.right : right;
  return lazyTarget(value) !== null;
}

/**
 * True when `statement` is a plain statement that leaves `target` unset: it
 * assigns `null` or `undefined` to it, deletes it, or replaces an object that
 * holds it (`cache = {}` for `cache.v`; a holder that is itself created once
 * replaces nothing).
 */
function emptyingStatement(statement: TSESTree.Statement, target: string): boolean {
  if (statement.type !== AST_NODE_TYPES.ExpressionStatement) return false;
  const expression = unwrap(statement.expression);
  if (expression.type === AST_NODE_TYPES.AssignmentExpression && expression.operator === '=') {
    const left = chainKey(expression.left);
    if (left === target) return isNullish(expression.right);
    return left !== null && target.startsWith(`${left}.`) && !createsOnce(expression);
  }
  if (expression.type === AST_NODE_TYPES.UnaryExpression && expression.operator === 'delete') {
    const removed = chainKey(expression.argument);
    return removed !== null && (removed === target || target.startsWith(`${removed}.`));
  }
  return false;
}

/**
 * True when the pass that runs `write` also empties `target` afterwards, so
 * the next pass finds it unset and initialises it again and the guard does not
 * make it once-only. Only the straight-line path is read: a statement after
 * the write, in its own block or a block around it, before any `return` or
 * `throw` on the way. An emptying under another branch
 * (`if (!dragging) { start.current = null; return; }`), before the write, or
 * in a nested function runs on another pass or at another time, and is not
 * counted.
 */
function emptiesTarget(write: TSESTree.Node, target: string): boolean {
  let child: TSESTree.Node = write;
  for (let current = write.parent; current != null && !isFunctionNode(current); current = current.parent) {
    if (current.type === AST_NODE_TYPES.BlockStatement || current.type === AST_NODE_TYPES.Program) {
      const after = current.body.slice(current.body.indexOf(child as TSESTree.Statement) + 1);
      for (const statement of after) {
        if (emptyingStatement(statement, target)) return true;
        if (
          statement.type === AST_NODE_TYPES.ReturnStatement ||
          statement.type === AST_NODE_TYPES.ThrowStatement
        ) {
          return false;
        }
      }
    }
    child = current;
  }
  return false;
}

/**
 * True when `node` is the value of a once-only initialisation of its target,
 * compared as a whole identifier or member chain, with the guard's polarity
 * checked:
 *
 * - `ref.current ??= new X()`, `ref.current ||= new X()`;
 * - `ref.current = ref.current ?? new X()` (the result goes back to the left side);
 * - `ref.current = new X()` in a branch that runs only while the target is unset
 *   (`if (ref.current === null)`, `if (!ref.current)`), or after an early return
 *   that fires whenever it is set (`if (ref.current) return;`).
 *
 * None of them counts when the same pass empties the target again
 * (`ref.current = undefined` after use): see `emptiesTarget`.
 */
export function isLazyInit(node: TSESTree.Node): boolean {
  const lazy = lazyTarget(node);
  if (lazy === null) return false;
  return lazy.key === '' || !emptiesTarget(lazy.write, lazy.key);
}

/**
 * True when `node` runs only on some passes through `stop` (a function): it
 * sits in a branch of an `if`, a `? :`, the right side of `&&` / `||` / `??`, a
 * `switch` case or a `catch` between itself and `stop`.
 */
export function isConditional(node: TSESTree.Node, stop: TSESTree.Node): boolean {
  let child: TSESTree.Node = node;
  for (let current = node.parent; current != null && current !== stop; current = current.parent) {
    switch (current.type) {
      case AST_NODE_TYPES.IfStatement:
      case AST_NODE_TYPES.ConditionalExpression:
        if (current.test !== child) return true;
        break;
      case AST_NODE_TYPES.LogicalExpression:
        if (current.right === child) return true;
        break;
      case AST_NODE_TYPES.SwitchCase:
      case AST_NODE_TYPES.CatchClause:
        return true;
      default:
        break;
    }
    child = current;
  }
  return false;
}
