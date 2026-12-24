import { calleePath, enclosingFunction, isFunctionNode, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { stateSetterSource } from './utils';

/*
 * The two ways an effect drops a stale result without a cancel flag:
 *
 *  - a counter: `const ticket = ++ref.current` on a `useRef` ref, compared with
 *    `ref.current` before the update. Every run of the effect must bump it: a run that returns
 *    first leaves the older reply current;
 *  - an updater that keeps the previous state unless a member of it still equals
 *    a `const` the effect bound before the async step:
 *    `setState((prev) => (prev.request === request ? next : prev))`.
 *
 * The guard must cover EVERY update that runs late (after an `await`, in a loop
 * that awaits, or inside a function the effect does not call on the spot), and no `await` may run between the two: not one in
 * the arguments of the update, and not one in a loop the guard is outside of. A
 * setter handed on as a value (`.catch(setError)`) cannot be guarded.
 */

type Test = (node: TSESTree.BinaryExpression) => boolean;
type Variables = ReadonlyMap<TSESLint.Scope.Variable, string>;

const CALLBACK_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally']);
const LOOPS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.DoWhileStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.WhileStatement,
]);

/** True when `test` evaluating to `when` means that a comparison `matches` accepts found its two sides equal. */
function implies(test: TSESTree.Expression, when: boolean, matches: Test): boolean {
  if (test.type === AST_NODE_TYPES.BinaryExpression && /^[!=]==?$/u.test(test.operator)) {
    return matches(test) && test.operator.startsWith('=') === when;
  }
  if (test.type === AST_NODE_TYPES.UnaryExpression && test.operator === '!') {
    return implies(test.argument, !when, matches);
  }
  return (
    test.type === AST_NODE_TYPES.LogicalExpression &&
    test.operator === (when ? '&&' : '||') &&
    (implies(test.left, when, matches) || implies(test.right, when, matches))
  );
}

/** True when the statement leaves the function or the loop iteration. */
function exits(statement: TSESTree.Statement): boolean {
  if (statement.type === AST_NODE_TYPES.BlockStatement) {
    const last = statement.body.at(-1);
    return last !== undefined && exits(last);
  }
  return (
    statement.type === AST_NODE_TYPES.ReturnStatement ||
    statement.type === AST_NODE_TYPES.ThrowStatement ||
    statement.type === AST_NODE_TYPES.ContinueStatement
  );
}

/**
 * True when every run of the effect reaches `declaration`: it is a statement of
 * the effect body, or of a function called on the spot there, with no `return`
 * or `throw` before it. `firstExit` holds where each function first leaves.
 */
function runsOnEveryRun(
  declaration: TSESTree.Node,
  effectFn: TSESTree.Node,
  firstExit: ReadonlyMap<TSESTree.Node, number>,
): boolean {
  let statement = declaration;
  for (;;) {
    const fn = statement.parent?.type === AST_NODE_TYPES.BlockStatement ? statement.parent.parent : undefined;
    if (fn === undefined || !isFunctionNode(fn) || (firstExit.get(fn) ?? Infinity) < statement.range[0]) return false;
    if (fn === effectFn) return true;
    const call = fn.parent;
    if (call?.type !== AST_NODE_TYPES.CallExpression || call.callee !== fn) return false;
    const outer = outermostUse(call);
    if (outer.type !== AST_NODE_TYPES.ExpressionStatement) return false;
    statement = outer;
  }
}

/** What holds the value of `call`, past `await`, `void` and a chain of promise handlers. */
function outermostUse(call: TSESTree.CallExpression): TSESTree.Node {
  let value: TSESTree.Node = call;
  for (;;) {
    const outer: TSESTree.Node = value.parent!;
    if (outer.type === AST_NODE_TYPES.UnaryExpression || outer.type === AST_NODE_TYPES.AwaitExpression) {
      value = outer;
    } else if (
      outer.type === AST_NODE_TYPES.MemberExpression &&
      outer.object === value &&
      outer.property.type === AST_NODE_TYPES.Identifier &&
      CALLBACK_METHODS.has(outer.property.name) &&
      outer.parent.type === AST_NODE_TYPES.CallExpression
    ) {
      value = outer.parent;
    } else {
      return outer;
    }
  }
}

/** True when `fn` runs where it is written and nothing can call it again: an unnamed function called on the spot. */
function runsAtOnce(fn: TSESTree.Node): boolean {
  return (
    fn.parent?.type === AST_NODE_TYPES.CallExpression &&
    fn.parent.callee === fn &&
    !(fn as TSESTree.FunctionExpression).id &&
    !(fn as TSESTree.FunctionExpression).generator
  );
}

/** True when `node` is bound by `useRef`, so it is the same object in every run of the effect. */
function isRef(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier) return false;
  const def = variableOf(node, sourceCode)?.defs[0];
  return (
    def?.type === 'Variable' &&
    def.node.init?.type === AST_NODE_TYPES.CallExpression &&
    /(?:^|\.)useRef$/u.test(calleePath(def.node.init.callee) ?? '')
  );
}

/** The largest entry of the ascending list that is below `limit`, by `at`. */
function lastBefore<T>(list: readonly T[], limit: number, at: (entry: T) => number): T | undefined {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(list[middle]!) < limit) low = middle + 1;
    else high = middle;
  }
  return list[low - 1];
}

/** `updater` returns its previous state unless a comparison `matches` accepts holds. */
function keepsPreviousState(
  updater: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  previous: string,
  matches: Test,
): boolean {
  const isPrevious = (node: TSESTree.Node | null): boolean =>
    node?.type === AST_NODE_TYPES.Identifier && node.name === previous;
  const isChoice = (node: TSESTree.Node | null): boolean =>
    node?.type === AST_NODE_TYPES.ConditionalExpression &&
    ((isPrevious(node.alternate) && implies(node.test, true, matches)) ||
      (isPrevious(node.consequent) && implies(node.test, false, matches)));
  if (updater.body.type !== AST_NODE_TYPES.BlockStatement) {
    return isChoice(updater.body);
  }
  for (const statement of updater.body.body) {
    if (statement.type === AST_NODE_TYPES.ReturnStatement) {
      return isChoice(statement.argument);
    }
    if (statement.type === AST_NODE_TYPES.IfStatement) {
      const then = statement.consequent;
      const returned = then.type === AST_NODE_TYPES.BlockStatement ? then.body[0] : then;
      return (
        returned?.type === AST_NODE_TYPES.ReturnStatement &&
        isPrevious(returned.argument) &&
        implies(statement.test, false, matches)
      );
    }
    // A loop or a `switch` above the check could return a new state first.
    if (
      statement.type !== AST_NODE_TYPES.VariableDeclaration &&
      statement.type !== AST_NODE_TYPES.ExpressionStatement
    ) {
      return false;
    }
  }
  return false;
}

/**
 * True when every late state update of the effect is behind a token check.
 * `nodes` is the whole effect in source order.
 */
export function isTokenGuarded(
  effectFn: TSESTree.Node,
  nodes: readonly TSESTree.Node[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  const awaits: number[] = [];
  let firstAsync = Infinity;
  const firstExit = new Map<TSESTree.Node, number>();
  for (const node of nodes) {
    if (node.type === AST_NODE_TYPES.ReturnStatement || node.type === AST_NODE_TYPES.ThrowStatement) {
      let fn: TSESTree.Node | undefined = node.parent;
      while (fn !== undefined && !isFunctionNode(fn)) fn = fn.parent;
      if (fn !== undefined && !firstExit.has(fn)) firstExit.set(fn, node.range[0]);
    }
    if (node.type === AST_NODE_TYPES.AwaitExpression || (node.type === AST_NODE_TYPES.ForOfStatement && node.await)) {
      awaits.push(node.range[0]);
      firstAsync = Math.min(firstAsync, node.range[0]);
    } else if (
      node.type === AST_NODE_TYPES.CallExpression &&
      node.callee.type === AST_NODE_TYPES.MemberExpression &&
      node.callee.property.type === AST_NODE_TYPES.Identifier &&
      CALLBACK_METHODS.has(node.callee.property.name)
    ) {
      for (const argument of node.arguments) firstAsync = Math.min(firstAsync, argument.range[0]);
    }
  }

  // `const` values bound before the async step, and among them the counter tokens with their ref.
  const bound = new Map<TSESLint.Scope.Variable, string>();
  const tokens = new Map<TSESLint.Scope.Variable, string>();
  for (const node of nodes) {
    if (
      node.type !== AST_NODE_TYPES.VariableDeclarator ||
      node.id.type !== AST_NODE_TYPES.Identifier ||
      (node.parent as TSESTree.VariableDeclaration).kind !== 'const' ||
      node.range[1] > firstAsync
    ) {
      continue;
    }
    const variable = variableOf(node.id, sourceCode);
    if (variable === null) continue;
    bound.set(variable, node.id.name);
    const init = node.init;
    if (
      init?.type === AST_NODE_TYPES.UpdateExpression &&
      init.operator === '++' &&
      init.prefix &&
      init.argument.type === AST_NODE_TYPES.MemberExpression &&
      sourceCode.getText(init.argument).endsWith('.current') &&
      isRef(init.argument.object, sourceCode) &&
      runsOnEveryRun(node.parent, effectFn, firstExit)
    ) {
      tokens.set(variable, sourceCode.getText(init.argument));
    }
  }

  const isOneOf = (node: TSESTree.Node, variables: Variables): string | undefined => {
    if (node.type !== AST_NODE_TYPES.Identifier) return undefined;
    const variable = variableOf(node, sourceCode);
    return variable === null ? undefined : variables.get(variable);
  };
  const isCounterCheck: Test = ({ left, right }) =>
    [
      [left, right],
      [right, left],
    ].some(([token, current]) => {
      const ref = isOneOf(token!, tokens);
      return ref !== undefined && sourceCode.getText(current as TSESTree.Node) === ref;
    });

  // Up to `end`, which for a call takes in its arguments: they run before the update.
  const lastAwaitBefore = (end: number): number => lastBefore(awaits, end, (start) => start) ?? -1;
  /** A later round of such a loop runs what is in it after an `await`. */
  const awaitsInLoop = (node: TSESTree.Node): boolean =>
    LOOPS.has(node.type) && lastAwaitBefore(node.range[1]) >= node.range[0];

  const exitGuards = new Map<TSESTree.BlockStatement, readonly TSESTree.IfStatement[]>();
  // Many updates can sit under one condition, so each condition is read once per branch.
  const branches = [new Map<TSESTree.Node, boolean>(), new Map<TSESTree.Node, boolean>()] as const;
  const counterImplied = (test: TSESTree.Expression, when: boolean): boolean => {
    const known = branches[when ? 0 : 1];
    let answer = known.get(test);
    if (answer === undefined) {
      answer = implies(test, when, isCounterCheck);
      known.set(test, answer);
    }
    return answer;
  };
  /** The counter check that must have held for `call` to run, with no `await` between it and the update. */
  const behindCounter = (call: TSESTree.CallExpression): boolean => {
    const lastAwait = lastAwaitBefore(call.range[1]);
    const holds = (test: TSESTree.Expression, when: boolean): boolean =>
      test.range[0] > lastAwait && counterImplied(test, when);
    let child: TSESTree.Node = call;
    while (!isFunctionNode(child) && child.parent !== undefined) {
      const parent: TSESTree.Node = child.parent;
      if (parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) {
        if (child !== parent.test && holds(parent.test, child === parent.consequent)) return true;
      } else if (parent.type === AST_NODE_TYPES.LogicalExpression) {
        if (parent.operator === '&&' && child === parent.right && holds(parent.left, true)) return true;
      } else if (parent.type === AST_NODE_TYPES.BlockStatement) {
        let guards = exitGuards.get(parent);
        if (guards === undefined) {
          guards = parent.body.filter(
            (statement): statement is TSESTree.IfStatement =>
              statement.type === AST_NODE_TYPES.IfStatement &&
              exits(statement.consequent) &&
              counterImplied(statement.test, false),
          );
          exitGuards.set(parent, guards);
        }
        const guard = lastBefore(guards, child.range[0], (statement) => statement.range[0]);
        if (guard !== undefined && guard.range[0] > lastAwait) return true;
      }
      // No check outside a loop that awaits covers its later rounds.
      if (awaitsInLoop(parent)) return false;
      child = parent;
    }
    return false;
  };

  const behindUpdater = ({ arguments: [updater] }: TSESTree.CallExpression): boolean => {
    if (
      (updater?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
        updater?.type !== AST_NODE_TYPES.FunctionExpression) ||
      updater.params[0]?.type !== AST_NODE_TYPES.Identifier
    ) {
      return false;
    }
    const previous = updater.params[0].name;
    return keepsPreviousState(updater, previous, ({ left, right }) =>
      [
        [left, right],
        [right, left],
      ].some(
        ([member, value]) =>
          member!.type === AST_NODE_TYPES.MemberExpression &&
          sourceCode.getText(member as TSESTree.Node).startsWith(`${previous}.`) &&
          isOneOf(value as TSESTree.Node, bound) !== undefined,
      ),
    );
  };

  const runsLate = (call: TSESTree.CallExpression): boolean => {
    // The awaits above it belong to other functions, which the effect does not wait for.
    if (isFunctionNode(effectFn) && !effectFn.async && enclosingFunction(call) === effectFn) return false;
    if (lastAwaitBefore(call.range[1]) !== -1) return true;
    let node: TSESTree.Node | undefined = call.parent;
    while (node !== undefined && node !== effectFn) {
      if (awaitsInLoop(node) || (isFunctionNode(node) && !runsAtOnce(node))) return true;
      node = node.parent;
    }
    return node !== effectFn;
  };

  return nodes.every((node) => {
    if (node.type !== AST_NODE_TYPES.Identifier) return true;
    const parent = node.parent;
    const isName =
      (parent.type === AST_NODE_TYPES.MemberExpression && parent.property === node && !parent.computed) ||
      (parent.type === AST_NODE_TYPES.Property && parent.key === node && !parent.shorthand);
    if (isName || stateSetterSource(node, sourceCode.getScope(node)) === null) return true;
    if (parent.type !== AST_NODE_TYPES.CallExpression || parent.callee !== node) return false;
    return !runsLate(parent) || behindCounter(parent) || behindUpdater(parent);
  });
}
