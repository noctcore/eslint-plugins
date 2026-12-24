import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/**
 * Counts, per function, the most writes one path through it can run.
 *
 * Read from the syntax as the traversal goes: the arms of an `if`, a `switch`
 * and a ternary start from the same count and the highest one carries on; an arm
 * that returns or throws carries nothing on. Loops and `&&` / `||` count in
 * sequence, and a `catch`, a `finally` and the code after a `try` start from the
 * highest count reached anywhere inside it.
 */
export interface WritePaths {
  /** Count one write. True when it is the first to reach the threshold in its function. */
  record(): boolean;
  /** Listeners that follow functions and branches. */
  readonly listeners: TSESLint.RuleListener;
}

interface FunctionCount {
  count: number;
  reported: boolean;
  /** The highest count reached inside each open `try`. */
  readonly peaks: number[];
}

interface Branch {
  /** The count every arm starts from. */
  readonly base: number;
  /** The highest count of an arm that reaches the code after the branch. */
  max?: number;
  /** The count of a `switch` case that falls into the next one. */
  carried?: number;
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

  function enterFunction(): void {
    functions.push({ count: 0, reported: false, peaks: [] });
  }
  function exitFunction(): void {
    functions.pop();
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
    if (!isArm) {
      return;
    }
    const branch = branches.get(parent) ?? { base: scope.count };
    branches.set(parent, branch);
    scope.count = Math.max(branch.base, branch.carried ?? 0);
  }

  function exitArm(node: TSESTree.Node): void {
    const scope = functions.at(-1);
    const branch = node.parent ? branches.get(node.parent) : undefined;
    if (scope === undefined || branch === undefined) {
      return;
    }
    if (node.type === AST_NODE_TYPES.SwitchCase) {
      const stops = node.consequent.some(leaves);
      const exits = !stops && breaks(node.consequent.at(-1));
      branch.carried = stops || exits ? undefined : scope.count;
      if (!exits) {
        return;
      }
    } else if (leaves(node)) {
      return;
    }
    branch.max = Math.max(branch.max ?? 0, scope.count);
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
    const ends = [branch.max, branch.carried, skippable ? branch.base : undefined].filter(
      (end) => end !== undefined,
    );
    scope.count = ends.length === 0 ? branch.base : Math.max(...ends);
  }

  return {
    record(): boolean {
      const scope = functions.at(-1);
      if (scope === undefined) {
        return false;
      }
      scope.count += 1;
      for (let i = 0; i < scope.peaks.length; i += 1) {
        scope.peaks[i] = Math.max(scope.peaks[i] ?? 0, scope.count);
      }
      if (scope.reported || scope.count < threshold) {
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
