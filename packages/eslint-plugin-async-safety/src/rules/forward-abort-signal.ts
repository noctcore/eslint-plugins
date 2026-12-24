import {
  AST_NODE_TYPES,
  forEachDescendant,
  isFunctionNode,
  walkSome,
  type FunctionNode,
  type TSESLint,
  type TSESTree,
  type VisitorKeys,
} from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import { calleeText } from '../utils';

const RULE_NAME = 'forward-abort-signal';

type RuleOptions = [];
type MessageIds = 'unforwardedSignal';

/*
 * A function that accepts an AbortSignal (a parameter named `signal` or typed
 * `AbortSignal`, `{ signal }`, or an inline object type with an `AbortSignal`
 * property) should forward it to the cancellable work it does. This flags such a
 * function when it `await`s a call (or calls `fetch`) yet never passes it on.
 *
 * Conservative by construction:
 *   - fires ONLY when the body contains an awaited call or a `fetch(...)`;
 *   - "forwarded" is any read of the signal that is not a member access
 *     (`signal.aborted`), passing a whole object parameter included;
 *   - wiring the abort by hand is forwarding too: `signal.addEventListener(...)`,
 *     `signal.onabort = ...` and `AbortSignal.any([signal, ...])`;
 *   - checking the signal between awaited steps stops the function by itself, so
 *     it passes unless it also calls `fetch`, which takes a signal;
 *   - a `signal` typed as something else (`NodeJS.Signals`) is skipped.
 * No fix: the correct call to thread it through is the author's choice.
 */

/** A signal a function receives: a binding, or the `property` of a bound object. */
interface SignalParam {
  readonly binding: string;
  readonly property?: string;
}

/** The members of a union or intersection type, or the type itself. */
function typeParts(type: TSESTree.TypeNode): readonly TSESTree.TypeNode[] {
  return type.type === AST_NODE_TYPES.TSUnionType || type.type === AST_NODE_TYPES.TSIntersectionType
    ? type.types.flatMap(typeParts)
    : [type];
}

/** `AbortSignal` or `globalThis.AbortSignal`, alone or in a union or intersection. */
function isAbortSignalType(type: TSESTree.TypeNode): boolean {
  return typeParts(type).some((part) => {
    if (part.type !== AST_NODE_TYPES.TSTypeReference) {
      return false;
    }
    const path = part.typeName.type === AST_NODE_TYPES.TSQualifiedName
      ? part.typeName.left.type === AST_NODE_TYPES.Identifier && `${part.typeName.left.name}.${part.typeName.right.name}`
      : part.typeName.type === AST_NODE_TYPES.Identifier && part.typeName.name;
    return path === 'AbortSignal' || path === 'globalThis.AbortSignal';
  });
}

/** The properties of an inline object type that are typed `AbortSignal`. */
function signalProperties(type: TSESTree.TypeNode): string[] {
  return typeParts(type)
    .flatMap((part) => (part.type === AST_NODE_TYPES.TSTypeLiteral ? part.members : []))
    .flatMap((member) => {
      if (member.type !== AST_NODE_TYPES.TSPropertySignature || member.key.type !== AST_NODE_TYPES.Identifier) {
        return [];
      }
      const annotation = member.typeAnnotation?.typeAnnotation;
      return annotation !== undefined && isAbortSignalType(annotation) ? [member.key.name] : [];
    });
}

/** Collect the signals the parameters carry. */
function signalParams(params: readonly TSESTree.Parameter[]): {
  signals: SignalParam[];
  reportNode: TSESTree.Node | null;
} {
  const signals: SignalParam[] = [];
  let reportNode: TSESTree.Node | null = null;

  const consider = (signal: SignalParam, node: TSESTree.Node): void => {
    signals.push(signal);
    reportNode ??= node;
  };

  for (const rawParam of params) {
    let param: TSESTree.Node = rawParam;
    if (param.type === AST_NODE_TYPES.AssignmentPattern) {
      param = param.left; // `signal = ...` default.
    }
    if (param.type === AST_NODE_TYPES.Identifier) {
      const annotation = param.typeAnnotation?.typeAnnotation;
      if (annotation === undefined ? param.name === 'signal' : isAbortSignalType(annotation)) {
        consider({ binding: param.name }, param);
      } else if (annotation !== undefined) {
        for (const property of signalProperties(annotation)) {
          consider({ binding: param.name, property }, param);
        }
      }
      continue;
    }
    if (param.type === AST_NODE_TYPES.ObjectPattern) {
      for (const property of param.properties) {
        if (
          property.type !== AST_NODE_TYPES.Property ||
          property.key.type !== AST_NODE_TYPES.Identifier ||
          property.key.name !== 'signal'
        ) {
          continue;
        }
        let value: TSESTree.Node = property.value;
        if (value.type === AST_NODE_TYPES.AssignmentPattern) {
          value = value.left;
        }
        if (value.type === AST_NODE_TYPES.Identifier) {
          consider({ binding: value.name }, property);
        }
      }
    }
  }

  return { signals, reportNode };
}

/** The function body contains an awaited call or a direct `fetch(...)` call. */
function hasCancellableWork(fn: TSESTree.Node, keys: VisitorKeys): boolean {
  return walkSome(
    fn,
    keys,
    (node) =>
      (node.type === AST_NODE_TYPES.AwaitExpression &&
        node.argument.type === AST_NODE_TYPES.CallExpression) ||
      (node.type === AST_NODE_TYPES.CallExpression && calleeText(node.callee) === 'fetch'),
  );
}

const FETCH_CALLEES: ReadonlySet<string> = new Set(['fetch', 'globalThis.fetch', 'window.fetch']);

function callsFetch(fn: TSESTree.Node, keys: VisitorKeys): boolean {
  return walkSome(
    fn,
    keys,
    (node) => node.type === AST_NODE_TYPES.CallExpression && FETCH_CALLEES.has(calleeText(node.callee) ?? ''),
  );
}

/** The name of a member access, or null when only the run knows it (`init[key]`). */
function memberName({ computed, property }: TSESTree.MemberExpression): string | null {
  return !computed && property.type === AST_NODE_TYPES.Identifier ? property.name : null;
}

/**
 * The expression through which a read of a binding reaches the signal: the read
 * itself, or `binding.signal` for a signal held in a property. Null when the read
 * takes another property of the object.
 */
function signalRead(read: TSESTree.Node, property: string | undefined): TSESTree.Node | null {
  const parent = read.parent;
  if (property === undefined || parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== read) {
    return read; // the signal itself, or the whole object handed on.
  }
  const name = memberName(parent);
  if (name === null) {
    return parent; // `init[key]` may be the signal, and is not a check of it.
  }
  return name === property ? parent : null;
}

const HAND_WIRED_MEMBERS: ReadonlySet<string> = new Set(['addEventListener', 'onabort']);
const CHECK_MEMBERS: ReadonlySet<string> = new Set(['aborted', 'throwIfAborted']);

/** The member read off `read` (`aborted` in `signal.aborted`), or null. */
function memberOf(read: TSESTree.Node): string | null {
  const parent = read.parent;
  return parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === read ? (memberName(parent) ?? '') : null;
}

/**
 * A read that is the object of a member access (`signal.aborted`,
 * `signal.throwIfAborted()`) is a check, not a forward. Hooking the abort event
 * (`signal.addEventListener(...)`, `signal.onabort = ...`) is forwarding by hand.
 */
function isCheckOnlyRead(read: TSESTree.Node): boolean {
  const member = memberOf(read);
  return member !== null && !HAND_WIRED_MEMBERS.has(member);
}

const LOOPS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** Where a subtree awaits: the loops that do, and where each function's first await ends. */
function awaitPoints(fn: TSESTree.Node, keys: VisitorKeys) {
  const loops = new Set<TSESTree.Node>();
  const firstEnd = new Map<TSESTree.Node, number>();
  forEachDescendant(fn, keys, (node) => {
    const forAwait = node.type === AST_NODE_TYPES.ForOfStatement && node.await;
    if (!forAwait && node.type !== AST_NODE_TYPES.AwaitExpression) {
      return;
    }
    // `return await x` leaves the function, so no later check runs after it.
    const leaves =
      node.parent?.type === AST_NODE_TYPES.ReturnStatement || node.parent?.type === AST_NODE_TYPES.ThrowStatement;
    let current: TSESTree.Node | undefined = forAwait ? node : node.parent;
    for (; current != null && !isFunctionNode(current); current = current.parent) {
      if (LOOPS.has(current.type)) {
        loops.add(current);
      }
    }
    if (current != null && !leaves) {
      firstEnd.set(current, Math.min(node.range[1], firstEnd.get(current) ?? Infinity));
    }
  });
  return { loops, firstEnd };
}

/** The variable a local function is called by: `function stopped()` or `const stopped = () => ...`. */
function localName(
  fn: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | undefined {
  if (fn.type === AST_NODE_TYPES.FunctionDeclaration) {
    return sourceCode.getDeclaredVariables(fn).find((variable) => variable.name === fn.id?.name);
  }
  const parent = fn.parent;
  return parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id.type === AST_NODE_TYPES.Identifier
    ? sourceCode.getDeclaredVariables(parent)[0]
    : undefined;
}

/**
 * True when one of the `checks` of a signal runs between awaited steps of `fn`:
 * inside a loop that awaits, or after an await. A check in a local function also
 * runs where that function is called.
 */
function checkedBetweenSteps(
  checks: readonly TSESTree.Node[],
  fn: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  const { loops, firstEnd } = awaitPoints(fn, sourceCode.visitorKeys);
  // Shared by all checks: a local function is followed to its calls only once.
  const followed = new Set<TSESTree.Node>();
  const runsBetweenSteps = (site: TSESTree.Node): boolean => {
    let position = site.range[0];
    for (let node: TSESTree.Node | undefined = site; node != null; node = node.parent) {
      if (loops.has(node)) {
        return true;
      }
      if (!isFunctionNode(node)) {
        continue;
      }
      if ((firstEnd.get(node) ?? Infinity) <= position) {
        return true;
      }
      if (node === fn) {
        return false;
      }
      const name = localName(node, sourceCode);
      if (name === undefined) {
        position = node.range[0]; // an inline callback runs where it is written.
        continue;
      }
      if (followed.has(node)) {
        return false;
      }
      followed.add(node);
      return name.references.some(
        ({ identifier }) =>
          identifier.parent?.type === AST_NODE_TYPES.CallExpression &&
          identifier.parent.callee === identifier &&
          runsBetweenSteps(identifier),
      );
    }
    return false;
  };
  return checks.some(runsBetweenSteps);
}

export const forwardAbortSignalRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A function that accepts an `AbortSignal` (param named `signal` or typed `AbortSignal`) but awaits a call without ever forwarding it leaves that work uncancellable.',
    },
    schema: [],
    messages: {
      unforwardedSignal:
        '`{{name}}` is an AbortSignal but is never forwarded to a call in this function. Thread it into the awaited work (e.g. `fetch(url, { signal })`) so the operation can be cancelled.',
    },
  },
  defaultOptions: [],
  create(context) {
    function check(fn: FunctionNode): void {
      const { signals, reportNode } = signalParams(fn.params);
      const keys = context.sourceCode.visitorKeys;
      if (reportNode === null || !hasCancellableWork(fn, keys)) {
        return;
      }

      const declared = context.sourceCode.getDeclaredVariables(fn);
      let fetches: boolean | undefined;
      for (const { binding, property } of signals) {
        const variable = declared.find((candidate) => candidate.name === binding);
        if (variable === undefined) {
          continue;
        }
        const reads = variable.references.flatMap((ref) =>
          ref.isRead() ? (signalRead(ref.identifier, property) ?? []) : [],
        );
        if (reads.some((read) => !isCheckOnlyRead(read))) {
          continue;
        }
        const checks = reads.filter((read) => CHECK_MEMBERS.has(memberOf(read) ?? ''));
        if (
          checks.length > 0 &&
          !(fetches ??= callsFetch(fn, keys)) &&
          checkedBetweenSteps(checks, fn, context.sourceCode)
        ) {
          continue;
        }
        context.report({
          node: reportNode,
          messageId: 'unforwardedSignal',
          data: { name: property === undefined ? binding : `${binding}.${property}` },
        });
        return; // one report per function is enough.
      }
    }

    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
});
