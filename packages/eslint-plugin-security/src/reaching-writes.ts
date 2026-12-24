import { type FunctionNode, isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { decoratorsOf } from './utils';
import { ELEMENT_CALLBACKS, peelTypeWrappers } from './value-flow';

/*
 * Which writes of a local binding can reach each read of it, found by one
 * forward walk over the function that owns the binding. The walk follows
 * branches (`if`, `? :`, `&&`, `||`, `??`, `?.`, `switch`), loops (run until
 * the set at the loop head stops growing), `break` and `continue` (with
 * labels), and `return` / `throw`. A plain `=` replaces the binding's writes
 * with itself; a `let` or `const` declared without a value in a loop clears
 * them. A binding whose only write is its declaration needs no walk at all.
 * A parameter or function declaration that a `var` redeclares is a write at
 * the function's entry whose value is not known.
 *
 * One walk serves every followed binding of a function that has more than
 * one write (see `computeReachingForScope`), with a persistent tree of
 * per-binding sets as its state so a write costs a path copy rather than a
 * copy of every set. It covers only the statements of the owning function (or
 * program) from the first that mentions any of those bindings to the last
 * (see `spanOf`), within a budget of {@link BASE_STEP_BUDGET} node visits or
 * {@link STEPS_PER_BINDING} per binding, whichever is more. A function with
 * one such binding walks only the statements of its declaring block that
 * span it. When the shared walk runs past its budget, each binding a rule
 * asks about is walked again on its own: over its own span, within
 * {@link BASE_STEP_BUDGET}. So is a binding with a read the shared walk found
 * no path to, since a `return` before its own statements leaves them
 * unreached only because the shared span started earlier.
 *
 * Only bindings whose writes are all plain `=` (or initializers) in the
 * owning function are followed (see `plainWrites`), so a write in a nested
 * function never has to be placed. Where the order is not known, the walk
 * keeps a write rather than drop it:
 *
 *   - a `catch` or `finally` starts from the set before the `try` plus every
 *     write inside it, since a throw can land anywhere, and a `break` or
 *     `continue` that leaves a `try` with a `finally` also carries every
 *     write in that `finally`;
 *   - a read the walk does not reach in order (in a nested function, a class
 *     body) is given every write. The one nested function walked in place is
 *     a callback an array literal's method runs during the call
 *     (`[x].forEach((v) => ...)`), walked after the call's other arguments;
 *   - when the walk of a binding on its own runs past its budget, or a walk
 *     ends without having passed some write of a binding, every read of that
 *     binding is given every write.
 */

type Variable = TSESLint.Scope.Variable;
type Scope = TSESLint.Scope.Scope;
type VisitorKeys = TSESLint.SourceCode.VisitorKeys;
type WriteSet = ReadonlySet<TSESTree.Identifier>;
/** Persistent 32-way tree node mapping `varId -> WriteSet | undefined`. */
type TreeNode = readonly (WriteSet | TreeNode | undefined)[];
/** The writes that can hold at a point, or null when no path reaches it. */
type State = TreeNode | null;
/**
 * The plain writes of one binding: the written identifier and the values it can
 * be given. A parameter or function declaration a `var` redeclares is a write at
 * the function's entry whose value is not known (a parameter keeps its defaults).
 */
type PlainWrites = ReadonlyMap<TSESTree.Identifier, readonly TSESTree.Expression[]>;
/** Per binding: the writes that can reach each read, or null when the walk gave up. */
type Reaching = ReadonlyMap<TSESTree.Identifier, WriteSet> | null;

/**
 * Node visits allowed for the walk of one binding alone, and the least a
 * shared walk gets, before the walk gives up.
 */
const BASE_STEP_BUDGET = 200_000;
/** Extra node visits a shared walk gets per binding it serves, past {@link BASE_STEP_BUDGET}. */
const STEPS_PER_BINDING = 50;
const TREE_WIDTH = 32;
const TREE_SHIFT = 5;
const TREE_MASK = TREE_WIDTH - 1;
const EMPTY_TREE: TreeNode = [];

/** Child keys that only hold types, never values. */
const TYPE_KEYS: ReadonlySet<string> = new Set(['typeAnnotation', 'typeArguments', 'typeParameters', 'returnType']);

const LOOPS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** Thrown when the walk runs past its step budget (see {@link BASE_STEP_BUDGET}). */
const OVER_BUDGET = Symbol('over budget');
/** Cached for a binding whose function's shared walk ran past its budget: walk it alone when asked. */
const WALK_ALONE = Symbol('walk alone');

interface JumpTarget {
  readonly kind: 'loop' | 'switch' | 'label';
  readonly labels: readonly string[];
  breakState: State;
  continueState: State;
}

/** An open `try` (or its `catch`) whose `finally` runs on the way out of a jump. */
interface FinallyFrame {
  readonly kind: 'finally';
  readonly writes: readonly TSESTree.Identifier[];
}

type Frame = JumpTarget | FinallyFrame;

function unionWriteSets(a: WriteSet | undefined, b: WriteSet | undefined): WriteSet | undefined {
  if (a === b || b === undefined || b.size === 0) {
    return a;
  }
  if (a === undefined || a.size === 0) {
    return b;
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

function sameWriteSet(a: WriteSet | undefined, b: WriteSet | undefined): boolean {
  if (a === b) {
    return true;
  }
  const sizeA = a?.size ?? 0;
  const sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) {
    return false;
  }
  if (a === undefined || b === undefined) {
    return true;
  }
  for (const write of a) {
    if (!b.has(write)) {
      return false;
    }
  }
  return true;
}

function treeDepth(variableCount: number): number {
  let depth = 0;
  let capacity = TREE_WIDTH;
  while (variableCount > capacity) {
    depth += 1;
    capacity *= TREE_WIDTH;
  }
  return depth;
}

function treeGet(node: TreeNode, depth: number, index: number): WriteSet | undefined {
  let current: TreeNode | WriteSet | undefined = node;
  for (let shift = depth * TREE_SHIFT; shift >= 0; shift -= TREE_SHIFT) {
    if (current === undefined) {
      return undefined;
    }
    current = (current as TreeNode)[(index >>> shift) & TREE_MASK];
  }
  return current as WriteSet | undefined;
}

function treeSet(
  node: TreeNode | undefined,
  depth: number,
  index: number,
  value: WriteSet | undefined,
): TreeNode {
  if (depth === 0) {
    const arr = node as readonly (WriteSet | undefined)[] | undefined;
    const next = arr === undefined ? [] : [...arr];
    next[index & TREE_MASK] = value;
    return next;
  }
  const slot = (index >>> (depth * TREE_SHIFT)) & TREE_MASK;
  const arr = node as readonly (TreeNode | undefined)[] | undefined;
  const child = arr?.[slot];
  const updated = treeSet(child, depth - 1, index, value);
  if (updated === child && arr !== undefined) {
    return arr;
  }
  const next = arr === undefined ? [] : [...arr];
  next[slot] = updated;
  return next;
}

function treeUnion(a: TreeNode | undefined, b: TreeNode | undefined, depth: number): TreeNode | undefined {
  if (a === b) {
    return a;
  }
  if (a === undefined) {
    return b;
  }
  if (b === undefined) {
    return a;
  }
  if (depth === 0) {
    const arrA = a as readonly (WriteSet | undefined)[];
    const arrB = b as readonly (WriteSet | undefined)[];
    const len = Math.max(arrA.length, arrB.length);
    let out: (WriteSet | undefined)[] | undefined;
    for (let i = 0; i < len; i += 1) {
      const va = arrA[i];
      const vb = arrB[i];
      const merged = unionWriteSets(va, vb);
      if (merged !== va) {
        out ??= [...arrA];
        out[i] = merged;
      }
    }
    return out ?? arrA;
  }
  const arrA = a as readonly (TreeNode | undefined)[];
  const arrB = b as readonly (TreeNode | undefined)[];
  const len = Math.max(arrA.length, arrB.length);
  let out: (TreeNode | undefined)[] | undefined;
  for (let i = 0; i < len; i += 1) {
    const ca = arrA[i];
    const cb = arrB[i];
    const merged = treeUnion(ca, cb, depth - 1);
    if (merged !== ca) {
      out ??= [...arrA];
      out[i] = merged;
    }
  }
  return out ?? arrA;
}

/** True when no binding under `node` holds a write (a cleared slot leaves an allocated but empty subtree). */
function treeEmpty(node: TreeNode | WriteSet | undefined, depth: number): boolean {
  if (node === undefined) {
    return true;
  }
  if (depth < 0) {
    return (node as WriteSet).size === 0;
  }
  return (node as TreeNode).every((child) => treeEmpty(child, depth - 1));
}

function treeSame(a: TreeNode | undefined, b: TreeNode | undefined, depth: number): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return treeEmpty(a ?? b, depth);
  }
  if (depth === 0) {
    const arrA = a as readonly (WriteSet | undefined)[];
    const arrB = b as readonly (WriteSet | undefined)[];
    const len = Math.max(arrA.length, arrB.length);
    for (let i = 0; i < len; i += 1) {
      if (!sameWriteSet(arrA[i], arrB[i])) {
        return false;
      }
    }
    return true;
  }
  const arrA = a as readonly (TreeNode | undefined)[];
  const arrB = b as readonly (TreeNode | undefined)[];
  const len = Math.max(arrA.length, arrB.length);
  for (let i = 0; i < len; i += 1) {
    if (!treeSame(arrA[i], arrB[i], depth - 1)) {
      return false;
    }
  }
  return true;
}

/**
 * True for a callback handed to an array method on an array literal
 * (`[x].forEach(cb)`): it runs, synchronously, before the call returns.
 */
function runsDuringCall(node: TSESTree.Node): node is TSESTree.FunctionExpression | TSESTree.ArrowFunctionExpression {
  if (node.type !== AST_NODE_TYPES.FunctionExpression && node.type !== AST_NODE_TYPES.ArrowFunctionExpression) {
    return false;
  }
  const call = node.parent;
  if (
    node.async ||
    node.generator ||
    call.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== node ||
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

export function within(node: TSESTree.Node, outer: TSESTree.Node): boolean {
  return node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];
}

class ReachingWalk {
  private steps = 0;
  private readonly frames: Frame[] = [];
  /** One entry per open `?.` chain: the sets that skipped the rest of it. */
  private readonly chains: State[] = [];
  private readonly sortedWrites: readonly TSESTree.Identifier[];
  private readonly singletons = new Map<TSESTree.Identifier, WriteSet>();
  /** Every write the walk has passed, reachable or not. */
  readonly passed = new Set<TSESTree.Identifier>();
  /** Every read the walk reached with no path to it (after a `return`, `throw`, `break` or endless loop). */
  readonly unreached = new Set<TSESTree.Identifier>();
  readonly atRead = new Map<TSESTree.Identifier, Set<TSESTree.Identifier>>();

  constructor(
    /** Each followed write, with the index of the binding it writes. */
    private readonly owner: ReadonlyMap<TSESTree.Identifier, number>,
    /** Each read of a followed binding, with the index of the binding. */
    private readonly readOf: ReadonlyMap<TSESTree.Identifier, number>,
    /** Each followed binding's declared name, with the index of the binding. */
    private readonly declaredOf: ReadonlyMap<TSESTree.Identifier, number>,
    private readonly depth: number,
    private readonly stepBudget: number,
    private readonly visitorKeys: VisitorKeys,
  ) {
    this.sortedWrites = [...owner.keys()].sort((a, b) => a.range[0] - b.range[0]);
  }

  private union(a: State, b: State): State {
    if (a === null) {
      return b;
    }
    if (b === null || b === a) {
      return a;
    }
    return treeUnion(a, b, this.depth) ?? a;
  }

  private sameState(a: State, b: State): boolean {
    if (a === b) {
      return true;
    }
    if (a === null || b === null) {
      return false;
    }
    return treeSame(a, b, this.depth);
  }

  private singleton(write: TSESTree.Identifier): WriteSet {
    let set = this.singletons.get(write);
    if (set === undefined) {
      set = new Set([write]);
      this.singletons.set(write, set);
    }
    return set;
  }

  /** The writes that hold after `node` runs, given the writes that held before it. */
  walk(node: TSESTree.Node | null | undefined, state: State): State {
    if (node == null) {
      return state;
    }
    this.steps += 1;
    if (this.steps > this.stepBudget) {
      throw OVER_BUDGET;
    }
    switch (node.type) {
      case AST_NODE_TYPES.Identifier: {
        const varId = this.readOf.get(node);
        if (varId !== undefined) {
          this.record(node, varId, state);
        }
        return state;
      }
      case AST_NODE_TYPES.FunctionDeclaration:
      case AST_NODE_TYPES.FunctionExpression:
      case AST_NODE_TYPES.ArrowFunctionExpression:
        // A callback run during its call is walked by the call, after the other arguments.
        return state;
      case AST_NODE_TYPES.ClassDeclaration:
      case AST_NODE_TYPES.ClassExpression:
        return this.classHead(node, state);
      case AST_NODE_TYPES.AssignmentExpression:
        return this.assignment(node, state);
      case AST_NODE_TYPES.VariableDeclarator:
        return this.declarator(node, state);
      case AST_NODE_TYPES.LogicalExpression: {
        const left = this.walk(node.left, state);
        return this.union(left, this.walk(node.right, left));
      }
      case AST_NODE_TYPES.ConditionalExpression:
      case AST_NODE_TYPES.IfStatement: {
        const tested = this.walk(node.test, state);
        const otherwise = node.alternate == null ? tested : this.walk(node.alternate, tested);
        return this.union(this.walk(node.consequent, tested), otherwise);
      }
      case AST_NODE_TYPES.AssignmentPattern: {
        const fallback = this.walk(node.right, state);
        return this.walk(node.left, this.union(state, fallback));
      }
      case AST_NODE_TYPES.ChainExpression: {
        this.chains.push(null);
        const done = this.walk(node.expression, state);
        return this.union(done, this.chains.pop() ?? null);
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
      case AST_NODE_TYPES.NewExpression:
        return this.call(node, state);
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
      case AST_NODE_TYPES.BreakStatement:
        this.jump(node.label, false, state);
        return null;
      case AST_NODE_TYPES.ContinueStatement:
        this.jump(node.label, true, state);
        return null;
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

  private record(read: TSESTree.Identifier, varId: number, state: State): void {
    if (state === null) {
      this.unreached.add(read);
    }
    const held = state === null ? undefined : treeGet(state, this.depth, varId);
    if (held === undefined || held.size === 0) {
      if (!this.atRead.has(read)) {
        this.atRead.set(read, new Set());
      }
      return;
    }
    const existing = this.atRead.get(read);
    if (existing === undefined) {
      this.atRead.set(read, new Set(held));
    } else {
      for (const write of held) {
        existing.add(write);
      }
    }
  }

  /** `state` with the writes of `varId` replaced by `write` (none when it is undefined). */
  private replace(state: State, varId: number, write: TSESTree.Identifier | undefined): State {
    if (state === null) {
      return null;
    }
    const value = write === undefined ? undefined : this.singleton(write);
    if (treeGet(state, this.depth, varId) === value) {
      return state;
    }
    return treeSet(state, this.depth, varId, value);
  }

  /** The state after `target` is written, when it is a followed write; `state` otherwise. */
  private written(target: TSESTree.Node | undefined, state: State): State | undefined {
    if (target?.type !== AST_NODE_TYPES.Identifier) {
      return undefined;
    }
    const varId = this.owner.get(target);
    if (varId === undefined) {
      return undefined;
    }
    this.passed.add(target);
    return this.replace(state, varId, target);
  }

  private skipRest(optional: boolean, state: State): void {
    const last = this.chains.length - 1;
    if (optional && last >= 0) {
      this.chains[last] = this.union(this.chains[last] ?? null, state);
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

  private call(node: TSESTree.CallExpression | TSESTree.NewExpression, state: State): State {
    let current = this.walk(node.callee, state);
    this.skipRest(node.type === AST_NODE_TYPES.CallExpression && node.optional, current);
    const callbacks: FunctionNode[] = [];
    for (const argument of node.arguments) {
      if (runsDuringCall(argument)) {
        callbacks.push(argument);
      } else {
        current = this.walk(argument, current);
      }
    }
    // The callback runs once every argument is in; no followed write happens inside it.
    for (const callback of callbacks) {
      this.walkFunction(callback, current);
    }
    return current;
  }

  /**
   * The parts of a class that run where it is defined: decorators, `extends`,
   * computed keys. Their order differs between decorator flavors, so a read in
   * any part sees every write in the head, and the class ends with what the
   * parts give in source order plus any write in the head.
   */
  private classHead(node: TSESTree.ClassDeclaration | TSESTree.ClassExpression, state: State): State {
    const parts: TSESTree.Node[] = [...decoratorsOf(node)];
    if (node.superClass != null) {
      parts.push(node.superClass);
    }
    for (const member of node.body.body) {
      if (member.type === AST_NODE_TYPES.StaticBlock || member.type === AST_NODE_TYPES.TSIndexSignature) {
        continue;
      }
      parts.push(...decoratorsOf(member));
      if (member.computed) {
        parts.push(member.key);
      }
    }
    const anyOrder = this.withWritesIn(node, state);
    let current = state;
    for (const part of parts) {
      this.walk(part, anyOrder);
      current = this.walk(part, current);
    }
    return this.withWritesIn(node, current);
  }

  private assignment(node: TSESTree.AssignmentExpression, state: State): State {
    if (node.operator === '&&=' || node.operator === '||=' || node.operator === '??=') {
      const left = this.walk(node.left, state);
      return this.union(left, this.walk(node.right, left));
    }
    if (node.operator === '=' && node.left.type === AST_NODE_TYPES.Identifier) {
      const after = this.walk(node.right, state);
      return this.written(node.left, after) ?? after;
    }
    if (node.operator === '=' && node.left.type !== AST_NODE_TYPES.MemberExpression) {
      // A destructuring target runs its defaults after the value.
      return this.walk(node.left, this.walk(node.right, state));
    }
    return this.walk(node.right, this.walk(node.left, state));
  }

  private declarator(node: TSESTree.VariableDeclarator, state: State): State {
    const after = this.walk(node.init, state);
    const written = this.written(node.id, after);
    if (written !== undefined) {
      return written;
    }
    // `let r;` in a loop starts each pass undefined, so no earlier write survives it.
    const declared = this.declaredOf.get(node.id as TSESTree.Identifier);
    if (declared !== undefined && node.init == null && node.parent.kind !== 'var') {
      return this.replace(after, declared, undefined);
    }
    return node.id.type === AST_NODE_TYPES.Identifier ? after : this.walk(node.id, after);
  }

  /** The `for (x of ...)` / `for (x in ...)` target written at the start of a pass. */
  private assignLoopTarget(
    left: TSESTree.ForInStatement['left'] | TSESTree.ForOfStatement['left'],
    state: State,
  ): State {
    const target = left.type === AST_NODE_TYPES.VariableDeclaration ? left.declarations[0]?.id : left;
    const written = this.written(target, state);
    if (written !== undefined) {
      return written;
    }
    return target?.type === AST_NODE_TYPES.Identifier ? state : this.walk(target, state);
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
    this.frames.push(target);
    let head = entry;
    let exit: State = null;
    for (;;) {
      let next: State;
      switch (node.type) {
        case AST_NODE_TYPES.WhileStatement: {
          exit = this.walk(node.test, head);
          next = this.union(this.walk(node.body, exit), target.continueState);
          break;
        }
        case AST_NODE_TYPES.DoWhileStatement: {
          const ran = this.union(this.walk(node.body, head), target.continueState);
          exit = this.walk(node.test, ran);
          next = exit;
          break;
        }
        case AST_NODE_TYPES.ForStatement: {
          const tested = this.walk(node.test, head);
          exit = node.test == null ? null : tested;
          next = this.walk(node.update, this.union(this.walk(node.body, tested), target.continueState));
          break;
        }
        default: {
          // Zero passes, or the last one, leave the loop with the head set.
          exit = head;
          next = this.union(this.walk(node.body, this.assignLoopTarget(node.left, head)), target.continueState);
          break;
        }
      }
      const grown = this.union(entry, next);
      if (this.sameState(grown, head)) {
        break;
      }
      head = grown;
    }
    this.frames.pop();
    return this.union(exit, target.breakState);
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
    this.frames.push(target);
    const done = this.walk(body, state);
    this.frames.pop();
    return this.union(done, target.breakState);
  }

  private switchStatement(node: TSESTree.SwitchStatement, state: State): State {
    // Every case test before a match runs first; `default` runs only after all of them.
    let tested = this.walk(node.discriminant, state);
    const matched: State[] = [];
    for (const switchCase of node.cases) {
      if (switchCase.test != null) {
        tested = this.walk(switchCase.test, tested);
      }
      matched.push(tested);
    }
    const target: JumpTarget = { kind: 'switch', labels: [], breakState: null, continueState: null };
    this.frames.push(target);
    let fallthrough: State = null;
    let hasDefault = false;
    node.cases.forEach((switchCase, index) => {
      hasDefault ||= switchCase.test == null;
      let current = this.union(switchCase.test == null ? tested : (matched[index] ?? null), fallthrough);
      for (const statement of switchCase.consequent) {
        current = this.walk(statement, current);
      }
      fallthrough = current;
    });
    this.frames.pop();
    return this.union(this.union(fallthrough, target.breakState), hasDefault ? null : tested);
  }

  private tryStatement(node: TSESTree.TryStatement, state: State): State {
    const frame: FinallyFrame | null =
      node.finalizer == null ? null : { kind: 'finally', writes: this.writesIn(node.finalizer) };
    if (frame !== null) {
      this.frames.push(frame);
    }
    const tried = this.walk(node.block, state);
    const thrown = this.withWritesIn(node.block, state);
    let caught: State = null;
    if (node.handler != null) {
      caught = this.walk(node.handler.body, this.walk(node.handler.param, thrown));
    }
    if (frame !== null) {
      this.frames.pop();
    }
    const done = this.union(tried, caught);
    if (node.finalizer == null) {
      return done;
    }
    const anyway = node.handler == null ? thrown : this.withWritesIn(node.handler, thrown);
    this.walk(node.finalizer, anyway);
    return done === null ? null : this.walk(node.finalizer, done);
  }

  private writesIn(node: TSESTree.Node): TSESTree.Identifier[] {
    const [start, end] = node.range;
    let low = 0;
    let high = this.sortedWrites.length - 1;
    let first = this.sortedWrites.length;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const write = this.sortedWrites[middle] as TSESTree.Identifier;
      if (write.range[0] >= start) {
        first = middle;
        high = middle - 1;
      } else {
        low = middle + 1;
      }
    }
    const found: TSESTree.Identifier[] = [];
    for (let i = first; i < this.sortedWrites.length; i += 1) {
      const write = this.sortedWrites[i] as TSESTree.Identifier;
      if (write.range[0] >= end) {
        break;
      }
      if (write.range[1] <= end) {
        found.push(write);
      }
    }
    return found;
  }

  /** `state` plus `writes`: adds each write to its binding without touching other bindings. */
  private addWrites(writes: readonly TSESTree.Identifier[], state: State): State {
    if (state === null || writes.length === 0) {
      return state;
    }
    const byVar = new Map<number, Set<TSESTree.Identifier>>();
    for (const write of writes) {
      const varId = this.owner.get(write);
      if (varId === undefined) {
        continue;
      }
      let extra = byVar.get(varId);
      if (extra === undefined) {
        extra = new Set();
        byVar.set(varId, extra);
      }
      extra.add(write);
    }
    let current: TreeNode = state;
    for (const [varId, extra] of byVar) {
      const existing = treeGet(current, this.depth, varId);
      const merged = unionWriteSets(existing, extra);
      if (merged !== existing) {
        current = treeSet(current, this.depth, varId, merged);
      }
    }
    return current;
  }

  /** `state` plus every write inside `node`: what can hold after `node` stops anywhere. */
  private withWritesIn(node: TSESTree.Node, state: State): State {
    return this.addWrites(this.writesIn(node), state);
  }

  /**
   * Hands `state` to the loop, `switch` or label a `break` / `continue` leaves
   * to, plus the writes of every `finally` it runs on the way out.
   */
  private jump(label: TSESTree.Identifier | null, isContinue: boolean, state: State): void {
    let carried = state;
    for (let index = this.frames.length - 1; index >= 0; index -= 1) {
      const frame = this.frames[index];
      if (frame === undefined) {
        continue;
      }
      if (frame.kind === 'finally') {
        carried = this.addWrites(frame.writes, carried);
        continue;
      }
      const matches = label !== null ? frame.labels.includes(label.name) : frame.kind !== 'label';
      if (matches && (!isContinue || frame.kind === 'loop')) {
        if (isContinue) {
          frame.continueState = this.union(frame.continueState, carried);
        } else {
          frame.breakState = this.union(frame.breakState, carried);
        }
        return;
      }
    }
  }
}

const plainWritesCache = new WeakMap<Variable, PlainWrites | null>();

/**
 * Every write of `variable` with the values it is given, when the binding is
 * declared by plain-name `var`s (or one `let` / `const`) and every write is a
 * plain `=` (or an initializer) in the function that declares it. A parameter
 * or function declaration the `var` redeclares is a write at the function's
 * entry (see `entryWrites`). Null otherwise: a parameter or function on its
 * own, an import, a destructuring, a compound write such as `+=`, or a write in
 * a nested function.
 */
function plainWrites(variable: Variable): PlainWrites | null {
  const cached = plainWritesCache.get(variable);
  if (cached !== undefined) {
    return cached;
  }
  const writes = collectPlainWrites(variable);
  plainWritesCache.set(variable, writes);
  return writes;
}

/**
 * The declarations of `variable` that hold a value from the function's entry:
 * a parameter or a function declaration that a `var` of the same function
 * redeclares.
 */
function entryWrites(variable: Variable): TSESTree.Identifier[] {
  return variable.defs
    .filter((def) => def.type === 'Parameter' || def.type === 'FunctionName')
    .map((def) => def.name as TSESTree.Identifier);
}

function collectPlainWrites(variable: Variable): PlainWrites | null {
  if (
    !variable.defs.some((def) => def.type === 'Variable') ||
    !variable.defs.every(
      (def) =>
        def.type === 'Parameter' ||
        def.type === 'FunctionName' ||
        (def.type === 'Variable' && def.node.id.type === AST_NODE_TYPES.Identifier),
    )
  ) {
    return null;
  }
  const home = variable.scope.variableScope;
  const writes = new Map<TSESTree.Identifier, TSESTree.Expression[]>();
  for (const entry of entryWrites(variable)) {
    writes.set(entry, []);
  }
  for (const reference of variable.references) {
    if (!reference.isWrite()) {
      continue;
    }
    const parent = reference.identifier.parent;
    const plain =
      reference.init === true ||
      (parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.operator === '=');
    if (
      reference.from.variableScope !== home ||
      !plain ||
      reference.writeExpr == null ||
      reference.identifier.type !== AST_NODE_TYPES.Identifier
    ) {
      return null;
    }
    const value = reference.writeExpr as TSESTree.Expression;
    // A parameter's own default (`r = x`, `{ r = x }`) is one more value of its entry write.
    // A default of an enclosing pattern (`{ r } = x`, and `{ r = y } = x` for its `x`) holds
    // a part of `x`, not `x`: scope analysis gives each enclosing default its own write
    // reference on `r`, so only the reference whose value is `r`'s own default counts.
    const values = writes.get(reference.identifier);
    if (values === undefined) {
      writes.set(reference.identifier, [value]);
    } else if (
      reference.identifier.parent?.type === AST_NODE_TYPES.AssignmentPattern &&
      reference.identifier.parent.left === reference.identifier &&
      reference.writeExpr === reference.identifier.parent.right
    ) {
      values.push(value);
    }
  }
  return writes;
}

/**
 * True when the binding's only write is its own declaration: it then holds at
 * every read (a read before it is in the dead zone, or `undefined` for a
 * `var`), so no walk is needed.
 */
function onlyDeclarationWrites(variable: Variable, writes: PlainWrites): boolean {
  return writes.size === 1 && variable.defs.some((def) => writes.has(def.name as TSESTree.Identifier));
}

/**
 * Per binding: the writes that can reach each read, null when the walk gave
 * up, or WALK_ALONE when it is to be walked on its own (see `computeReachingForScope`).
 */
const reachingCache = new WeakMap<Variable, Reaching | typeof WALK_ALONE>();

/**
 * The statements the walk for `block` has to cover: those of `block`, from the
 * first that mentions any batched binding to the last. Code before and after
 * cannot change what a read sees, so the walk stays as long as the span.
 * Null when the scope is not a plain statement list (a `for` head, a `switch`,
 * a `catch`, a parameter default): walk all of it.
 */
function spanOf(block: TSESTree.Node, mentions: readonly TSESTree.Node[]): readonly TSESTree.Node[] | null {
  let list: readonly TSESTree.Node[] | null = null;
  if (
    block.type === AST_NODE_TYPES.Program ||
    block.type === AST_NODE_TYPES.BlockStatement ||
    block.type === AST_NODE_TYPES.StaticBlock
  ) {
    list = block.body;
  } else if (
    isFunctionNode(block) &&
    block.body.type === AST_NODE_TYPES.BlockStatement &&
    mentions.every((mention) => within(mention, block.body))
  ) {
    list = block.body.body;
  }
  if (list === null) {
    return null;
  }
  let first = list.length;
  let last = -1;
  for (const mention of mentions) {
    const index = statementAt(list, mention.range[0]);
    if (index !== -1) {
      first = Math.min(first, index);
      last = Math.max(last, index);
    }
  }
  return last === -1 ? [] : list.slice(first, last + 1);
}

/** The index of the statement in `list` (in source order) that holds `offset`, or -1. */
export function statementAt(list: readonly TSESTree.Node[], offset: number): number {
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const statement = list[middle] as TSESTree.Node;
    if (offset < statement.range[0]) {
      high = middle - 1;
    } else if (offset >= statement.range[1]) {
      low = middle + 1;
    } else {
      return middle;
    }
  }
  return -1;
}

interface BatchedBinding {
  readonly variable: Variable;
  readonly writes: PlainWrites;
}

/**
 * Every multi-write followed binding in `home` (including its block scopes,
 * stopping at nested functions or static blocks) that is not yet cached.
 */
function collectScopeBindings(home: Scope): BatchedBinding[] {
  const bindings: BatchedBinding[] = [];
  const stack: Scope[] = [home];
  while (stack.length > 0) {
    const scope = stack.pop() as Scope;
    for (const variable of scope.variables) {
      if (reachingCache.has(variable)) {
        continue;
      }
      const writes = plainWrites(variable);
      if (writes !== null && !onlyDeclarationWrites(variable, writes)) {
        bindings.push({ variable, writes });
      }
    }
    for (const child of scope.childScopes) {
      if (child.variableScope === home) {
        stack.push(child);
      }
    }
  }
  return bindings;
}

/**
 * Walks `block` (only the span `spanOf` gives, when it can) for every binding
 * in `batch` at once, within `stepBudget` node visits. Gives each binding's
 * result in batch order (WALK_ALONE for a binding the shared walk could not
 * reach but its walk alone might), or OVER_BUDGET when the walk ran past the
 * budget.
 */
function walkBatch(
  batch: readonly BatchedBinding[],
  block: TSESTree.Node,
  stepBudget: number,
  visitorKeys: VisitorKeys,
): (Reaching | typeof WALK_ALONE)[] | typeof OVER_BUDGET {
  const owner = new Map<TSESTree.Identifier, number>();
  const readOf = new Map<TSESTree.Identifier, number>();
  const declaredOf = new Map<TSESTree.Identifier, number>();
  const mentions: TSESTree.Node[] = [];
  const writeCounts = new Array<number>(batch.length).fill(0);
  const depth = treeDepth(batch.length);
  // A parameter or function declaration holds from the function's entry, before any statement runs.
  const entries: TSESTree.Identifier[] = [];
  let entryState: TreeNode = EMPTY_TREE;

  for (let varId = 0; varId < batch.length; varId += 1) {
    const { variable, writes } = batch[varId] as BatchedBinding;
    writeCounts[varId] = writes.size;
    for (const write of writes.keys()) {
      owner.set(write, varId);
    }
    const entry = entryWrites(variable);
    if (entry.length > 0) {
      entries.push(...entry);
      entryState = treeSet(entryState, depth, varId, new Set(entry));
    }
    for (const def of variable.defs) {
      mentions.push(def.name);
      if (def.name.type === AST_NODE_TYPES.Identifier) {
        declaredOf.set(def.name, varId);
      }
    }
    for (const reference of variable.references) {
      mentions.push(reference.identifier);
      if (reference.isRead() && reference.identifier.type === AST_NODE_TYPES.Identifier) {
        readOf.set(reference.identifier, varId);
      }
    }
  }

  const walk = new ReachingWalk(owner, readOf, declaredOf, depth, stepBudget, visitorKeys);
  for (const write of entries) {
    walk.passed.add(write);
  }
  try {
    const span = spanOf(block, mentions);
    if (span !== null) {
      let state: State = entryState;
      for (const statement of span) {
        state = walk.walk(statement, state);
      }
    } else if (isFunctionNode(block)) {
      walk.walkFunction(block, entryState);
    } else {
      // A `for` head or a `switch` keeps its labels (`L: for (let r = ...; ...) { continue L; }`).
      let start: TSESTree.Node = block;
      while (start.parent?.type === AST_NODE_TYPES.LabeledStatement) {
        start = start.parent;
      }
      walk.walk(start, entryState);
    }
  } catch (error) {
    if (error === OVER_BUDGET) {
      return OVER_BUDGET;
    }
    throw error;
  }

  const passedCounts = new Array<number>(batch.length).fill(0);
  for (const write of walk.passed) {
    const varId = owner.get(write);
    if (varId !== undefined) {
      passedCounts[varId] = (passedCounts[varId] ?? 0) + 1;
    }
  }
  // A shared walk starts at the first statement that mentions any binding, so a jump there (a
  // `return`, or a `for (;;)` with no `break`) can leave a later binding's own statements with no
  // path to them, where its walk alone would have started after the jump. A read with no path and
  // no writes sends its binding to that walk alone; a walk of one binding already starts at its own
  // first mention.
  const walkAloneIds = new Set<number>();
  if (batch.length > 1) {
    for (const read of walk.unreached) {
      const varId = readOf.get(read);
      if (varId !== undefined && walk.atRead.get(read)?.size === 0) {
        walkAloneIds.add(varId);
      }
    }
  }
  // A write the walk never passed sits in syntax it does not know: trust none of that binding's sets.
  return batch.map((_, varId) => {
    if (passedCounts[varId] !== writeCounts[varId]) {
      return null;
    }
    return walkAloneIds.has(varId) ? WALK_ALONE : walk.atRead;
  });
}

/** The walk of `binding` alone, over its own span and within the base budget. */
function walkAlone(binding: BatchedBinding, visitorKeys: VisitorKeys): Reaching {
  const result = walkBatch([binding], binding.variable.scope.block, BASE_STEP_BUDGET, visitorKeys);
  const reaching = result === OVER_BUDGET ? null : (result[0] ?? null);
  // A batch of one never asks to be walked alone.
  return reaching === WALK_ALONE ? null : reaching;
}

/**
 * Fills `reachingCache` for every binding `collectScopeBindings` finds in
 * `home`, from one shared walk. When that walk runs past its budget (some
 * long-lived local stretches the span over a large function), each binding
 * is marked WALK_ALONE instead, and `reachingValues` walks it over its own
 * span the first time a read of it is asked for. So is a binding with a read
 * the shared walk found no path to (see `walkBatch`).
 */
function computeReachingForScope(home: Scope, visitorKeys: VisitorKeys): void {
  const batch = collectScopeBindings(home);
  const only = batch.length === 1 ? batch[0] : undefined;
  if (only !== undefined) {
    // A batch of one is already the walk alone.
    reachingCache.set(only.variable, walkAlone(only, visitorKeys));
    return;
  }
  if (batch.length === 0) {
    return;
  }
  const stepBudget = Math.max(BASE_STEP_BUDGET, batch.length * STEPS_PER_BINDING);
  const result = walkBatch(batch, home.block, stepBudget, visitorKeys);
  batch.forEach(({ variable }, varId) => {
    reachingCache.set(variable, result === OVER_BUDGET ? WALK_ALONE : (result[varId] ?? null));
  });
}

/**
 * The values `variable` can hold when `read` runs: the value of each plain
 * write that can reach it. Empty when the binding is not followed (see
 * `plainWrites`). A read the walk cannot place is given every write.
 */
export function reachingValues(
  variable: Variable,
  read: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Expression[] {
  const writes = plainWrites(variable);
  if (writes === null) {
    return [];
  }
  if (onlyDeclarationWrites(variable, writes)) {
    return [...writes.values()].flat();
  }
  if (!reachingCache.has(variable)) {
    computeReachingForScope(variable.scope.variableScope, sourceCode.visitorKeys);
  }
  let reaching = reachingCache.get(variable);
  if (reaching === WALK_ALONE) {
    reaching = walkAlone({ variable, writes }, sourceCode.visitorKeys);
    reachingCache.set(variable, reaching);
  }
  const held = reaching?.get(read);
  if (held === undefined) {
    return [...writes.values()].flat();
  }
  return [...held].flatMap((write) => writes.get(write) ?? []);
}
