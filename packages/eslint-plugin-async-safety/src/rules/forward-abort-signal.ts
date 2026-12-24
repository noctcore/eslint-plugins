import {
  AST_NODE_TYPES,
  forEachDescendant,
  isFunctionNode,
  unwrapTypeWrappers,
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
 *     (`signal.aborted`); on an object parameter the property, or the whole
 *     object, has to be handed on (an argument, a stored or returned value), so
 *     a test of it (`if (o.signal && ...)`) is not forwarding;
 *   - wiring the abort by hand is forwarding too: `signal.addEventListener(...)`,
 *     `signal.onabort = ...` and `AbortSignal.any([signal, ...])`;
 *   - checking the signal between awaited steps stops the function by itself, so
 *     it passes unless it also calls `fetch`, which takes a signal. A check in a
 *     `catch` handler that nothing awaited follows, other than a `finally`,
 *     only sorts the error of its `try` block, and is not such a step;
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

/** The name a property key spells out, or null when only the run knows it (`[key]`). */
function keyName(key: TSESTree.Node, computed: boolean): string | null {
  if (key.type === AST_NODE_TYPES.Literal) {
    return typeof key.value === 'string' ? key.value : null;
  }
  if (key.type === AST_NODE_TYPES.TemplateLiteral) {
    return key.expressions.length === 0 ? (key.quasis[0]?.value.cooked ?? null) : null;
  }
  return !computed && key.type === AST_NODE_TYPES.Identifier ? key.name : null;
}

/** The properties of an inline object type that are typed `AbortSignal`. */
function signalProperties(type: TSESTree.TypeNode): string[] {
  return typeParts(type)
    .flatMap((part) => (part.type === AST_NODE_TYPES.TSTypeLiteral ? part.members : []))
    .flatMap((member) => {
      if (member.type !== AST_NODE_TYPES.TSPropertySignature) {
        return [];
      }
      const name = keyName(member.key, member.computed);
      const annotation = member.typeAnnotation?.typeAnnotation;
      return name !== null && annotation !== undefined && isAbortSignalType(annotation) ? [name] : [];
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

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'window', 'self', 'global']);

/**
 * `fetch`, also read off a global object (`window['fetch']`), under a type wrapper
 * (`fetch!`), run through `call` or `apply`, or one side of a fallback
 * (`custom ?? fetch`).
 */
function isFetch(callee: TSESTree.Node): boolean {
  const node = unwrapTypeWrappers(callee);
  if (node.type === AST_NODE_TYPES.LogicalExpression) {
    return isFetch(node.left) || isFetch(node.right);
  }
  if (node.type === AST_NODE_TYPES.ConditionalExpression) {
    return isFetch(node.consequent) || isFetch(node.alternate);
  }
  if (node.type !== AST_NODE_TYPES.MemberExpression) {
    return calleeText(node) === 'fetch';
  }
  const name = keyName(node.property, node.computed);
  if ((name === 'call' || name === 'apply') && isFetch(node.object)) {
    return true;
  }
  const object = unwrapTypeWrappers(node.object);
  return object.type === AST_NODE_TYPES.Identifier && GLOBAL_OBJECTS.has(object.name) && name === 'fetch';
}

function callsFetch(fn: TSESTree.Node, keys: VisitorKeys): boolean {
  return walkSome(
    fn,
    keys,
    (node) => node.type === AST_NODE_TYPES.CallExpression && isFetch(node.callee),
  );
}

const VALUE_WRAPPERS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ChainExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSTypeAssertion,
  AST_NODE_TYPES.TSSatisfiesExpression,
]);

/** `node` with the type and optional chain wrappers around it, which leave its value as it is. */
function wrapped(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (current.parent != null && VALUE_WRAPPERS.has(current.parent.type)) {
    current = current.parent;
  }
  return current;
}

/**
 * The expressions through which the reads of a parameter reach a signal. For an
 * object parameter, `binding.signal` is kept under `signal`; a read of the whole
 * object, or of a member only the run names (`init[key]`), is kept under
 * `undefined`, as is every read of a signal itself.
 */
function groupReads(
  variable: TSESLint.Scope.Variable,
  object: boolean,
): ReadonlyMap<string | undefined, readonly TSESTree.Node[]> {
  const groups = new Map<string | undefined, TSESTree.Node[]>();
  for (const ref of variable.references) {
    if (!ref.isRead()) {
      continue;
    }
    let read: TSESTree.Node = ref.identifier;
    let property: string | undefined;
    const whole = wrapped(read);
    const parent = whole.parent;
    if (object && parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === whole) {
      read = parent;
      property = keyName(parent.property, parent.computed) ?? undefined;
    }
    const group = groups.get(property);
    if (group === undefined) {
      groups.set(property, [read]);
    } else {
      group.push(read);
    }
  }
  return groups;
}

const HAND_WIRED_MEMBERS: ReadonlySet<string> = new Set(['addEventListener', 'onabort']);
const CHECK_MEMBERS: ReadonlySet<string> = new Set(['aborted', 'throwIfAborted']);

/** The member read off `read` (`aborted` in `signal.aborted`), or null. */
function memberOf(read: TSESTree.Node): string | null {
  const object = wrapped(read);
  const parent = object.parent;
  return parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === object
    ? (keyName(parent.property, parent.computed) ?? '')
    : null;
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

/**
 * True when the value of `read` goes somewhere that can use the signal: an
 * argument, a stored value or a result. A test, a comparison or a member read of
 * it hands nothing on, and neither does taking a signal property apart.
 * `value` is `read` with the expressions around it that keep its value.
 */
function isHandedOn(read: TSESTree.Node, value: TSESTree.Node = wrapped(read)): boolean {
  const parent = value.parent;
  // `const { aborted } = o.signal` reads off the signal; `const { signal } = o` takes it along.
  const takesApart = (target: TSESTree.Node): boolean =>
    target.type === AST_NODE_TYPES.ObjectPattern && read.type === AST_NODE_TYPES.MemberExpression;
  // The expression around `value` can evaluate to it, so what takes that takes `value`.
  const passedThrough = (expression: TSESTree.Node): boolean => isHandedOn(read, wrapped(expression));
  switch (parent?.type) {
    case AST_NODE_TYPES.CallExpression:
    case AST_NODE_TYPES.NewExpression:
      // `Boolean(o.signal)` is a test spelled as a call.
      return parent.callee !== value && calleeText(parent.callee) !== 'Boolean';
    case AST_NODE_TYPES.Property:
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.AccessorProperty:
      return parent.value === value;
    case AST_NODE_TYPES.TemplateLiteral:
      // A tag receives each substitution as an argument.
      return parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression;
    case AST_NODE_TYPES.SpreadElement:
    case AST_NODE_TYPES.ArrayExpression:
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
    case AST_NODE_TYPES.YieldExpression:
    case AST_NODE_TYPES.JSXExpressionContainer:
    case AST_NODE_TYPES.JSXSpreadAttribute:
      return true;
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.right === value && !takesApart(parent.left);
    case AST_NODE_TYPES.VariableDeclarator:
      return !takesApart(parent.id);
    case AST_NODE_TYPES.ArrowFunctionExpression:
      return parent.body === value;
    case AST_NODE_TYPES.LogicalExpression:
      // The left of `&&` is passed along only when it is empty.
      return !(parent.operator === '&&' && parent.left === value) && passedThrough(parent);
    case AST_NODE_TYPES.ConditionalExpression:
      return parent.test !== value && passedThrough(parent);
    case AST_NODE_TYPES.SequenceExpression:
      return parent.expressions.at(-1) === value && passedThrough(parent);
    default:
      return false;
  }
}

const LOOPS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/**
 * Where a subtree awaits: the loops that do, where the first await of each
 * function and `catch` handler ends, and where the last one of each function
 * outside a `finally` starts. A `finally` runs whether or not a check before it
 * returns or throws, so no check stops it.
 */
function awaitPoints(fn: TSESTree.Node, keys: VisitorKeys) {
  const loops = new Set<TSESTree.Node>();
  const firstEnd = new Map<TSESTree.Node, number>();
  const lastStart = new Map<TSESTree.Node, number>();
  forEachDescendant(fn, keys, (node) => {
    const forAwait = node.type === AST_NODE_TYPES.ForOfStatement && node.await;
    if (!forAwait && node.type !== AST_NODE_TYPES.AwaitExpression) {
      return;
    }
    const scopes: TSESTree.Node[] = [];
    let caught = false;
    let cleanup = false;
    let child: TSESTree.Node = node;
    let current: TSESTree.Node | undefined = forAwait ? node : node.parent;
    for (; current != null && !isFunctionNode(current); child = current, current = current.parent) {
      if (LOOPS.has(current.type)) {
        loops.add(current);
      }
      if (current.type === AST_NODE_TYPES.CatchClause) {
        scopes.push(current);
      }
      // Code of this function still runs after the awaited value leaves a `try`.
      if (current.type === AST_NODE_TYPES.TryStatement) {
        caught ||= child === current.block || (child === current.handler && current.finalizer != null);
        cleanup ||= child === current.finalizer;
      }
    }
    if (current == null) {
      return;
    }
    if (!cleanup) {
      lastStart.set(current, Math.max(node.range[0], lastStart.get(current) ?? 0));
    }
    // Otherwise `return await x` leaves the function, so no later check runs after it.
    const leaves =
      node.parent?.type === AST_NODE_TYPES.ReturnStatement || node.parent?.type === AST_NODE_TYPES.ThrowStatement;
    if (leaves && !caught) {
      return;
    }
    for (const scope of [current, ...scopes]) {
      firstEnd.set(scope, Math.min(node.range[1], firstEnd.get(scope) ?? Infinity));
    }
  });
  return { loops, firstEnd, lastStart };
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
 * runs where that function is called. In a `catch` handler the awaits of its own
 * `try` block count only when the function awaits again after the check, outside a
 * `finally`: with no later step to stop, the check only sorts the error of failed work.
 */
function checkedBetweenSteps(
  checks: readonly TSESTree.Node[],
  fn: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
  { loops, firstEnd, lastStart }: ReturnType<typeof awaitPoints>,
): boolean {
  // Shared by all checks: a local function is followed to its calls only once.
  const followed = new Set<TSESTree.Node>();
  const sites = [...checks]; // grows with the calls of the functions that hold a check.
  const runsBetweenSteps = (site: TSESTree.Node): boolean => {
    let position = site.range[0];
    let handled: number | undefined; // where the check in a `catch` handler sits.
    for (let node: TSESTree.Node | undefined = site; node != null; node = node.parent) {
      if (loops.has(node)) {
        return true;
      }
      const awaited = (firstEnd.get(node) ?? Infinity) <= position;
      if (node.type === AST_NODE_TYPES.CatchClause) {
        if (awaited) {
          return true;
        }
        handled ??= position;
        position = node.parent.range[0]; // only what ran before the `try` is left.
        continue;
      }
      if (!isFunctionNode(node)) {
        continue;
      }
      // A handler's check after one await and before another is between two steps.
      const betweenSteps =
        handled !== undefined &&
        (firstEnd.get(node) ?? Infinity) <= handled &&
        (lastStart.get(node) ?? 0) > handled;
      if (awaited || betweenSteps) {
        return true;
      }
      handled = undefined;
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
      for (const { identifier } of name.references) {
        if (identifier.parent?.type === AST_NODE_TYPES.CallExpression && identifier.parent.callee === identifier) {
          sites.push(identifier);
        }
      }
      return false;
    }
    return false;
  };
  for (const site of sites) {
    if (runsBetweenSteps(site)) {
      return true;
    }
  }
  return false;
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
      let points: ReturnType<typeof awaitPoints> | undefined;
      // The references of a binding are walked once, however many properties of it are signals.
      const grouped = new Map<string, ReadonlyMap<string | undefined, readonly TSESTree.Node[]>>();
      for (const { binding, property } of signals) {
        const variable = declared.find((candidate) => candidate.name === binding);
        if (variable === undefined) {
          continue;
        }
        let groups = grouped.get(binding);
        if (groups === undefined) {
          groups = groupReads(variable, property !== undefined);
          grouped.set(binding, groups);
        }
        // What is read off no named property reaches every signal of the binding.
        const reads = [...(groups.get(undefined) ?? []), ...(property === undefined ? [] : (groups.get(property) ?? []))];
        const forwards = reads.some(
          // On a property, a member read that is not a check wires the abort by hand.
          (read) => !isCheckOnlyRead(read) && (property === undefined || memberOf(read) !== null || isHandedOn(read)),
        );
        if (forwards) {
          continue;
        }
        const checks = reads.filter((read) => CHECK_MEMBERS.has(memberOf(read) ?? ''));
        if (
          checks.length > 0 &&
          !(fetches ??= callsFetch(fn, keys)) &&
          checkedBetweenSteps(checks, fn, context.sourceCode, (points ??= awaitPoints(fn, keys)))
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
