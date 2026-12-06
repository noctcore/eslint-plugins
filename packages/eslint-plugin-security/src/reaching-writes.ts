import { type FunctionNode, isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { ELEMENT_CALLBACKS, peelTypeWrappers } from './value-flow';

/*
 * Which writes of a local binding can reach each read of it, found by one
 * forward walk over the function that owns the binding. The walk follows
 * branches (`if`, `? :`, `&&`, `||`, `??`, `?.`, `switch`), loops (run until
 * the set at the loop head stops growing), `break` and `continue` (with
 * labels), and `return` / `throw`. A plain `=` replaces the set with itself;
 * a `let` or `const` declared without a value in a loop resets it.
 *
 * Every step leans toward keeping a write, never toward dropping one:
 *
 *   - a `catch` or `finally` starts from the set before the `try` plus every
 *     write inside it, since a throw can land anywhere;
 *   - a read the walk does not reach in order (in a nested function, a class
 *     body, or past the step budget) is given every write. The one nested
 *     function walked in place is a callback an array literal's method runs
 *     right away (`[x].forEach((v) => ...)`).
 *
 * The caller only asks about bindings whose writes are all plain `=` in the
 * owning function, so a write in a nested function never has to be placed.
 */

type Variable = TSESLint.Scope.Variable;
type VisitorKeys = TSESLint.SourceCode.VisitorKeys;
type WriteSet = ReadonlySet<TSESTree.Identifier>;
/** The writes that can hold at a point, or null when no path reaches it. */
type State = WriteSet | null;

/** Node visits allowed per binding before every read is given every write. */
const STEP_BUDGET = 50_000;

/** Child keys that only hold types, never values. */
const TYPE_KEYS: ReadonlySet<string> = new Set(['typeAnnotation', 'typeArguments', 'typeParameters', 'returnType']);

const LOOPS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** Thrown when the walk runs past {@link STEP_BUDGET}. */
const OVER_BUDGET = Symbol('over budget');

interface JumpTarget {
  readonly kind: 'loop' | 'switch' | 'label';
  readonly labels: readonly string[];
  breakState: State;
  continueState: State;
}

function union(a: State, b: State): State {
  if (a === null) {
    return b;
  }
  if (b === null || b === a) {
    return a;
  }
  let grows = false;
  for (const write of b) {
    if (!a.has(write)) {
      grows = true;
      break;
    }
  }
  return grows ? new Set([...a, ...b]) : a;
}

function sameState(a: State, b: State): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.size !== b.size) {
    return false;
  }
  for (const write of a) {
    if (!b.has(write)) {
      return false;
    }
  }
  return true;
}

/**
 * True for a callback handed to an array method on an array literal
 * (`[x].forEach(cb)`): it runs, synchronously, before the call returns.
 */
function runsWhereItIsPassed(fn: TSESTree.FunctionExpression | TSESTree.ArrowFunctionExpression): boolean {
  const call = fn.parent;
  if (
    fn.async ||
    fn.generator ||
    call.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== fn ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    call.callee.optional ||
    call.callee.computed ||
    call.callee.property.type !== AST_NODE_TYPES.Identifier ||
    !ELEMENT_CALLBACKS.has(call.callee.property.name)
  ) {
    return false;
  }
  return peelTypeWrappers(call.callee.object).type === AST_NODE_TYPES.ArrayExpression;
}

function within(node: TSESTree.Node, outer: TSESTree.Node): boolean {
  return node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];
}

class ReachingWalk {
  private steps = 0;
  private readonly targets: JumpTarget[] = [];
  /** One entry per open `?.` chain: the sets that skipped the rest of it. */
  private readonly chains: State[] = [];
  readonly atRead = new Map<TSESTree.Identifier, Set<TSESTree.Identifier>>();

  constructor(
    private readonly writes: WriteSet,
    private readonly reads: ReadonlySet<TSESTree.Identifier>,
    private readonly declared: TSESTree.Identifier,
    private readonly visitorKeys: VisitorKeys,
  ) {}

  /** The writes that hold after `node` runs, given the writes that held before it. */
  walk(node: TSESTree.Node | null | undefined, state: State): State {
    if (node == null) {
      return state;
    }
    this.steps += 1;
    if (this.steps > STEP_BUDGET) {
      throw OVER_BUDGET;
    }
    switch (node.type) {
      case AST_NODE_TYPES.Identifier:
        if (this.reads.has(node)) {
          this.record(node, state);
        }
        return state;
      case AST_NODE_TYPES.FunctionDeclaration:
        return state;
      case AST_NODE_TYPES.FunctionExpression:
      case AST_NODE_TYPES.ArrowFunctionExpression:
        // `[x].forEach((v) => ...)` runs right here; no write of the binding happens inside it.
        if (runsWhereItIsPassed(node)) {
          this.walkFunction(node, state);
        }
        return state;
      case AST_NODE_TYPES.ClassDeclaration:
      case AST_NODE_TYPES.ClassExpression:
        return this.walk(node.superClass, state);
      case AST_NODE_TYPES.AssignmentExpression:
        return this.assignment(node, state);
      case AST_NODE_TYPES.VariableDeclarator:
        return this.declarator(node, state);
      case AST_NODE_TYPES.LogicalExpression: {
        const left = this.walk(node.left, state);
        return union(left, this.walk(node.right, left));
      }
      case AST_NODE_TYPES.ConditionalExpression:
      case AST_NODE_TYPES.IfStatement: {
        const tested = this.walk(node.test, state);
        const otherwise = node.alternate == null ? tested : this.walk(node.alternate, tested);
        return union(this.walk(node.consequent, tested), otherwise);
      }
      case AST_NODE_TYPES.AssignmentPattern: {
        const fallback = this.walk(node.right, state);
        return this.walk(node.left, union(state, fallback));
      }
      case AST_NODE_TYPES.ChainExpression: {
        this.chains.push(null);
        const done = this.walk(node.expression, state);
        return union(done, this.chains.pop() ?? null);
      }
      case AST_NODE_TYPES.MemberExpression: {
        let current = this.walk(node.object, state);
        this.skipRest(node.optional, current);
        if (node.computed) {
          current = this.walk(node.property, current);
        }
        return current;
      }
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression: {
        let current = this.walk(node.callee, state);
        this.skipRest(node.type === AST_NODE_TYPES.CallExpression && node.optional, current);
        for (const argument of node.arguments) {
          current = this.walk(argument, current);
        }
        return current;
      }
      case AST_NODE_TYPES.WhileStatement:
      case AST_NODE_TYPES.DoWhileStatement:
      case AST_NODE_TYPES.ForStatement:
      case AST_NODE_TYPES.ForInStatement:
      case AST_NODE_TYPES.ForOfStatement:
        return this.loop(node, [], state);
      case AST_NODE_TYPES.LabeledStatement:
        return this.labeled(node, state);
      case AST_NODE_TYPES.SwitchStatement:
        return this.switchStatement(node, state);
      case AST_NODE_TYPES.BreakStatement: {
        const target = this.jumpTarget(node.label, false);
        if (target !== undefined) {
          target.breakState = union(target.breakState, state);
        }
        return null;
      }
      case AST_NODE_TYPES.ContinueStatement: {
        const target = this.jumpTarget(node.label, true);
        if (target !== undefined) {
          target.continueState = union(target.continueState, state);
        }
        return null;
      }
      case AST_NODE_TYPES.ReturnStatement:
      case AST_NODE_TYPES.ThrowStatement:
        this.walk(node.argument, state);
        return null;
      case AST_NODE_TYPES.TryStatement:
        return this.tryStatement(node, state);
      default:
        return this.children(node, state);
    }
  }

  /** Walks a function's parameters (defaults run in order) and then its body. */
  walkFunction(fn: FunctionNode, state: State): void {
    let current = state;
    for (const param of fn.params) {
      current = this.walk(param, current);
    }
    this.walk(fn.body, current);
  }

  private record(read: TSESTree.Identifier, state: State): void {
    let held = this.atRead.get(read);
    if (held === undefined) {
      held = new Set();
      this.atRead.set(read, held);
    }
    for (const write of state ?? []) {
      held.add(write);
    }
  }

  private skipRest(optional: boolean, state: State): void {
    const last = this.chains.length - 1;
    if (optional && last >= 0) {
      this.chains[last] = union(this.chains[last] ?? null, state);
    }
  }

  private children(node: TSESTree.Node, state: State): State {
    let current = state;
    for (const key of this.visitorKeys[node.type] ?? []) {
      if (TYPE_KEYS.has(key)) {
        continue;
      }
      const value: unknown = Reflect.get(node, key);
      for (const child of Array.isArray(value) ? value : [value]) {
        if (typeof child === 'object' && child !== null && 'type' in child) {
          current = this.walk(child as TSESTree.Node, current);
        }
      }
    }
    return current;
  }

  private assignment(node: TSESTree.AssignmentExpression, state: State): State {
    if (node.operator === '&&=' || node.operator === '||=' || node.operator === '??=') {
      const left = this.walk(node.left, state);
      return union(left, this.walk(node.right, left));
    }
    if (node.operator === '=' && node.left.type === AST_NODE_TYPES.Identifier) {
      const after = this.walk(node.right, state);
      return this.writes.has(node.left) && after !== null ? new Set([node.left]) : after;
    }
    if (node.operator === '=' && node.left.type !== AST_NODE_TYPES.MemberExpression) {
      // A destructuring target runs its defaults after the value.
      return this.walk(node.left, this.walk(node.right, state));
    }
    return this.walk(node.right, this.walk(node.left, state));
  }

  private declarator(node: TSESTree.VariableDeclarator, state: State): State {
    const after = this.walk(node.init, state);
    if (after === null) {
      return null;
    }
    if (node.id.type === AST_NODE_TYPES.Identifier && this.writes.has(node.id)) {
      return new Set([node.id]);
    }
    // `let r;` in a loop starts each pass undefined, so no earlier write survives it.
    if (node.id === this.declared && node.init == null && node.parent.kind !== 'var') {
      return new Set();
    }
    return node.id.type === AST_NODE_TYPES.Identifier ? after : this.walk(node.id, after);
  }

  /** The `for (x of ...)` / `for (x in ...)` target written at the start of a pass. */
  private assignLoopTarget(
    left: TSESTree.ForInStatement['left'] | TSESTree.ForOfStatement['left'],
    state: State,
  ): State {
    if (state === null) {
      return null;
    }
    const target = left.type === AST_NODE_TYPES.VariableDeclaration ? left.declarations[0]?.id : left;
    if (target?.type === AST_NODE_TYPES.Identifier) {
      return this.writes.has(target) ? new Set([target]) : state;
    }
    return this.walk(target, state);
  }

  private loop(
    node:
      | TSESTree.WhileStatement
      | TSESTree.DoWhileStatement
      | TSESTree.ForStatement
      | TSESTree.ForInStatement
      | TSESTree.ForOfStatement,
    labels: readonly string[],
    state: State,
  ): State {
    let entry = state;
    if (node.type === AST_NODE_TYPES.ForStatement) {
      entry = this.walk(node.init, state);
    } else if (node.type === AST_NODE_TYPES.ForInStatement || node.type === AST_NODE_TYPES.ForOfStatement) {
      entry = this.walk(node.right, state);
    }
    const target: JumpTarget = { kind: 'loop', labels, breakState: null, continueState: null };
    this.targets.push(target);
    let head = entry;
    let exit: State = null;
    for (;;) {
      let next: State;
      switch (node.type) {
        case AST_NODE_TYPES.WhileStatement: {
          exit = this.walk(node.test, head);
          next = union(this.walk(node.body, exit), target.continueState);
          break;
        }
        case AST_NODE_TYPES.DoWhileStatement: {
          const ran = union(this.walk(node.body, head), target.continueState);
          exit = this.walk(node.test, ran);
          next = exit;
          break;
        }
        case AST_NODE_TYPES.ForStatement: {
          const tested = this.walk(node.test, head);
          exit = node.test == null ? null : tested;
          next = this.walk(node.update, union(this.walk(node.body, tested), target.continueState));
          break;
        }
        default: {
          // Zero passes, or the last one, leave the loop with the head set.
          exit = head;
          next = union(this.walk(node.body, this.assignLoopTarget(node.left, head)), target.continueState);
          break;
        }
      }
      const grown = union(entry, next);
      if (sameState(grown, head)) {
        break;
      }
      head = grown;
    }
    this.targets.pop();
    return union(exit, target.breakState);
  }

  private labeled(node: TSESTree.LabeledStatement, state: State): State {
    const labels: string[] = [node.label.name];
    let body: TSESTree.Statement = node.body;
    while (body.type === AST_NODE_TYPES.LabeledStatement) {
      labels.push(body.label.name);
      body = body.body;
    }
    if (LOOPS.has(body.type)) {
      return this.loop(body as Parameters<ReachingWalk['loop']>[0], labels, state);
    }
    const target: JumpTarget = { kind: 'label', labels, breakState: null, continueState: null };
    this.targets.push(target);
    const done = this.walk(body, state);
    this.targets.pop();
    return union(done, target.breakState);
  }

  private switchStatement(node: TSESTree.SwitchStatement, state: State): State {
    let tested = this.walk(node.discriminant, state);
    const target: JumpTarget = { kind: 'switch', labels: [], breakState: null, continueState: null };
    this.targets.push(target);
    let fallthrough: State = null;
    let hasDefault = false;
    for (const switchCase of node.cases) {
      if (switchCase.test == null) {
        hasDefault = true;
      } else {
        tested = this.walk(switchCase.test, tested);
      }
      let current = union(tested, fallthrough);
      for (const statement of switchCase.consequent) {
        current = this.walk(statement, current);
      }
      fallthrough = current;
    }
    this.targets.pop();
    return union(union(fallthrough, target.breakState), hasDefault ? null : tested);
  }

  private tryStatement(node: TSESTree.TryStatement, state: State): State {
    const tried = this.walk(node.block, state);
    const thrown = this.withWritesIn(node.block, state);
    const caught = node.handler == null ? null : this.walk(node.handler.body, thrown);
    const done = union(tried, caught);
    if (node.finalizer == null) {
      return done;
    }
    const anyway = node.handler == null ? thrown : this.withWritesIn(node.handler.body, thrown);
    this.walk(node.finalizer, anyway);
    return done === null ? null : this.walk(node.finalizer, done);
  }

  /** `state` plus every write inside `node`: what can hold after `node` stops anywhere. */
  private withWritesIn(node: TSESTree.Node, state: State): State {
    if (state === null) {
      return null;
    }
    const inside = [...this.writes].filter((write) => within(write, node));
    return union(state, new Set(inside));
  }

  private jumpTarget(label: TSESTree.Identifier | null, isContinue: boolean): JumpTarget | undefined {
    for (let index = this.targets.length - 1; index >= 0; index -= 1) {
      const target = this.targets[index];
      if (target === undefined) {
        continue;
      }
      if (label !== null ? target.labels.includes(label.name) : target.kind !== 'label') {
        if (!isContinue || target.kind === 'loop') {
          return target;
        }
      }
    }
    return undefined;
  }
}

/** Per binding: the writes that can reach each read, or null when the walk gave up. */
const reachingCache = new WeakMap<Variable, ReadonlyMap<TSESTree.Identifier, WriteSet> | null>();

function computeReaching(
  variable: Variable,
  writes: WriteSet,
  visitorKeys: VisitorKeys,
): ReadonlyMap<TSESTree.Identifier, WriteSet> | null {
  const declared = variable.defs[0]?.name;
  if (declared?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const reads = new Set<TSESTree.Identifier>();
  for (const reference of variable.references) {
    if (reference.isRead() && reference.identifier.type === AST_NODE_TYPES.Identifier) {
      reads.add(reference.identifier);
    }
  }
  const walk = new ReachingWalk(writes, reads, declared, visitorKeys);
  const home = variable.scope.variableScope.block;
  try {
    if (isFunctionNode(home)) {
      walk.walkFunction(home, new Set());
    } else {
      walk.walk(home, new Set());
    }
  } catch (error) {
    if (error === OVER_BUDGET) {
      return null;
    }
    throw error;
  }
  return walk.atRead;
}

/**
 * The writes of `variable` (from `writes`, all plain `=` or initializers in the
 * function that owns it) that can still hold when `read` runs. A read the walk
 * cannot place is given every write.
 */
export function reachingWrites(
  variable: Variable,
  writes: WriteSet,
  read: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): WriteSet {
  let reaching = reachingCache.get(variable);
  if (reaching === undefined) {
    reaching = computeReaching(variable, writes, sourceCode.visitorKeys);
    reachingCache.set(variable, reaching);
  }
  return reaching?.get(read) ?? writes;
}
