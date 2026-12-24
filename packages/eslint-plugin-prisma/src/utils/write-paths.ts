import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/**
 * Counts, per function, the most writes one path through it can run.
 *
 * Read from the syntax as the traversal goes: the arms of an `if`, a `switch`
 * and a ternary start from the same count and the highest one carries on; an arm
 * that returns or throws carries nothing on, unless a `break` in it can leave the
 * branch first. A branch inside a loop is not split, because its arms can both
 * run on different iterations. Loops and `&&` / `||` count in sequence, and a
 * `catch`, a `finally` and the code after a `try` start from the highest count
 * reached anywhere inside it.
 */
export interface WritePaths {
  /**
   * Count one write. True when it is the first in its function to reach the
   * threshold on a path that writes through the root client. Writes on a
   * transaction client alone never do: they commit together.
   */
  record(onRoot: boolean): boolean;
  /** Listeners that follow functions and branches. */
  readonly listeners: TSESLint.RuleListener;
}

/** What one path has written so far. */
interface Count {
  readonly writes: number;
  /** Whether one of them goes through the root client. */
  readonly root: boolean;
}

/** The most that any of the paths has written. */
function highest(...[first, ...rest]: [Count, ...Count[]]): Count {
  return rest.reduce(
    (most, next) => ({ writes: Math.max(most.writes, next.writes), root: most.root || next.root }),
    first,
  );
}

interface FunctionCount {
  count: Count;
  reported: boolean;
  /** The highest count reached inside each open `try`. */
  readonly peaks: Count[];
  /** How many loops are open. */
  loops: number;
}

interface Branch {
  /** The count every arm starts from. */
  readonly base: Count;
  /** The highest count of an arm that reaches the code after the branch. */
  max?: Count;
  /** The count of a `switch` case that falls into the next one. */
  carried?: Count;
}

const LOOPS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** True when the `break` ends this statement. */
function endsAt(node: TSESTree.Node, jump: TSESTree.BreakStatement): boolean {
  if (jump.label) {
    return node.type === AST_NODE_TYPES.LabeledStatement && node.label.name === jump.label.name;
  }
  return node.type === AST_NODE_TYPES.SwitchStatement || LOOPS.has(node.type);
}

/** True when the statement never reaches the one after it: it returns or throws. */
function leaves(node: TSESTree.Node): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement:
      return node.body.some(leaves);
    case AST_NODE_TYPES.IfStatement:
      return node.alternate != null && leaves(node.consequent) && leaves(node.alternate);
    case AST_NODE_TYPES.TryStatement:
      return (
        (node.finalizer != null && leaves(node.finalizer)) ||
        (leaves(node.block) && (node.handler == null || leaves(node.handler.body)))
      );
    default:
      return false;
  }
}

/** True when a `switch` case ends in `break`. */
function breaks(node: TSESTree.Node | undefined): boolean {
  return node?.type === AST_NODE_TYPES.BlockStatement
    ? breaks(node.body.at(-1))
    : node?.type === AST_NODE_TYPES.BreakStatement;
}

export function createWritePaths(threshold: number): WritePaths {
  const functions: FunctionCount[] = [];
  const branches = new Map<TSESTree.Node, Branch>();
  /** The nodes a `break` can leave before their end. */
  const broken = new Set<TSESTree.Node>();

  function enterFunction(): void {
    functions.push({ count: { writes: 0, root: false }, reported: false, peaks: [], loops: 0 });
  }
  function exitFunction(): void {
    functions.pop();
  }
  function enterLoop(): void {
    const scope = functions.at(-1);
    if (scope !== undefined) {
      scope.loops += 1;
    }
  }
  function exitLoop(): void {
    const scope = functions.at(-1);
    if (scope !== undefined) {
      scope.loops -= 1;
    }
  }

  /** Any node: when it is an arm of a branch, rewind the count to where the arm starts. */
  function enterArm(node: TSESTree.Node): void {
    const scope = functions.at(-1);
    const parent = node.parent;
    if (scope === undefined || !parent) {
      return;
    }
    if (parent.type === AST_NODE_TYPES.TryStatement) {
      if (node === parent.handler || node === parent.finalizer) {
        scope.count = scope.peaks.at(-1) ?? scope.count;
      }
      return;
    }
    const isArm =
      parent.type === AST_NODE_TYPES.SwitchStatement
        ? node.type === AST_NODE_TYPES.SwitchCase
        : (parent.type === AST_NODE_TYPES.IfStatement ||
            parent.type === AST_NODE_TYPES.ConditionalExpression) &&
          (node === parent.consequent || node === parent.alternate);
    if (!isArm || scope.loops > 0) {
      return;
    }
    const branch = branches.get(parent) ?? { base: scope.count };
    branches.set(parent, branch);
    scope.count = highest(branch.base, branch.carried ?? branch.base);
  }

  function exitArm(node: TSESTree.Node): void {
    const scope = functions.at(-1);
    const branch = node.parent ? branches.get(node.parent) : undefined;
    if (scope === undefined || branch === undefined) {
      return;
    }
    if (node.type === AST_NODE_TYPES.SwitchCase) {
      const runsOn = !node.consequent.some(leaves) && !breaks(node.consequent.at(-1));
      branch.carried = runsOn ? scope.count : undefined;
      if (!broken.has(node)) {
        return;
      }
    } else if (leaves(node) && !broken.has(node)) {
      return;
    }
    branch.max = highest(branch.max ?? scope.count, scope.count);
  }

  /** After the branch: the highest arm, counting the path that takes none. */
  function exitBranch(
    node: TSESTree.IfStatement | TSESTree.ConditionalExpression | TSESTree.SwitchStatement,
  ): void {
    const scope = functions.at(-1);
    const branch = branches.get(node);
    if (scope === undefined || branch === undefined) {
      return;
    }
    branches.delete(node);
    const skippable =
      node.type === AST_NODE_TYPES.SwitchStatement
        ? !node.cases.some((c) => c.test === null)
        : node.type === AST_NODE_TYPES.IfStatement && node.alternate == null;
    const [first = branch.base, ...rest] = [
      branch.max,
      branch.carried,
      skippable ? branch.base : undefined,
    ].filter((end) => end !== undefined);
    scope.count = highest(first, ...rest);
  }

  return {
    record(onRoot): boolean {
      const scope = functions.at(-1);
      if (scope === undefined) {
        return false;
      }
      scope.count = { writes: scope.count.writes + 1, root: scope.count.root || onRoot };
      for (let i = 0; i < scope.peaks.length; i += 1) {
        scope.peaks[i] = highest(scope.peaks[i] ?? scope.count, scope.count);
      }
      if (scope.reported || !scope.count.root || scope.count.writes < threshold) {
        return false;
      }
      scope.reported = true;
      return true;
    },
    listeners: {
      FunctionDeclaration: enterFunction,
      'FunctionDeclaration:exit': exitFunction,
      FunctionExpression: enterFunction,
      'FunctionExpression:exit': exitFunction,
      ArrowFunctionExpression: enterFunction,
      'ArrowFunctionExpression:exit': exitFunction,
      // The least specific selector runs first, so an arm that is itself a write
      // is rewound before it is counted. The exits below are more specific than
      // the node types, so a nested branch closes before the arm holding it.
      '*': enterArm,
      'IfStatement > .consequent:exit': exitArm,
      'IfStatement > .alternate:exit': exitArm,
      'ConditionalExpression > .consequent:exit': exitArm,
      'ConditionalExpression > .alternate:exit': exitArm,
      'SwitchCase:exit': exitArm,
      'IfStatement:exit': exitBranch,
      'ConditionalExpression:exit': exitBranch,
      'SwitchStatement:exit': exitBranch,
      ForStatement: enterLoop,
      'ForStatement:exit': exitLoop,
      ForInStatement: enterLoop,
      'ForInStatement:exit': exitLoop,
      ForOfStatement: enterLoop,
      'ForOfStatement:exit': exitLoop,
      WhileStatement: enterLoop,
      'WhileStatement:exit': exitLoop,
      DoWhileStatement: enterLoop,
      'DoWhileStatement:exit': exitLoop,
      BreakStatement(jump: TSESTree.BreakStatement): void {
        let node: TSESTree.Node = jump;
        while (node.parent && !endsAt(node.parent, jump)) {
          broken.add(node);
          node = node.parent;
        }
        broken.add(node);
      },
      TryStatement(): void {
        const scope = functions.at(-1);
        scope?.peaks.push(scope.count);
      },
      'TryStatement:exit'(): void {
        const scope = functions.at(-1);
        if (scope !== undefined) {
          scope.count = scope.peaks.pop() ?? scope.count;
        }
      },
    },
  };
}
