import { ASTUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { isFunctionNode, walkSome } from './ast';

/*
 * Path containment tests, shared by the rules that accept a checked path:
 * which test on a resolved path proves it stays under a base directory, and
 * whether that test decides control flow for a sink.
 *
 * A test counts only when its result guards the sink: an `if` before it that
 * returns, throws, breaks or continues when the path is outside, an `if`,
 * `?:`, `&&` or `||` around it that runs it only when the path is inside, or a
 * configured guard called as a statement before it (one that throws). A test
 * whose result is ignored, one that guards some other statement, and one in a
 * nested function do not count. The tests:
 *
 *  - `full.startsWith(base + sep)`: the argument ends in a separator after
 *    some base text (`base + path.sep`, `` `${base}/` ``, `'/srv/app/'`), or
 *    `/srv/app-evil` passes a test for `/srv/app`;
 *  - `path.relative(base, full)` refused when it climbs (`startsWith('..')`,
 *    or both `=== '..'` and `startsWith('..' + sep)`) and when it is absolute
 *    (`path.isAbsolute`, which `relative` returns across Windows drives).
 *    The refusals read one stored result, or inline calls that cannot differ
 *    from one evaluation to the next (see `mayVary`);
 *  - a configured guard call that takes the path (`isInside(base, full)`).
 *
 * The base must be one the input cannot pick, and not one every path is under:
 * a bare separator, `''`, `'.'`, `process.cwd()`, `path.join()` or anything
 * built only from such parts proves nothing (see `isBroadBase`). A binding
 * the test reads is that base only when every write that can still run
 * before the test ends is absent: an earlier write, a write in a branch or
 * a closure, or another name that holds the binding (a plain alias or a
 * destructuring), means the test does not count. A `for...of` or `for...in`
 * variable is the collection it walks, and a `for...of` of an array counts
 * only when every element is a base. A `let` or `var` in a function or
 * module that calls `eval` directly, or that has a `with`, is not that base
 * even when no assignment is visible. A parameter stays a base. A write
 * that can only run after the test leaves the initializer in place.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;

const MAX_DEPTH = 8;

/** What a rule tells the matcher about the file and the path under test. */
export interface PathContainmentContext {
  readonly sourceCode: SourceCode;
  /** The `path` function a callee names (`relative`, `isAbsolute`, `resolve`), or null. */
  readonly pathFunction: (callee: TSESTree.Node) => string | null;
  /** True for the `path.sep` constant (or an imported `sep`). */
  readonly isPathSep: (node: TSESTree.Node) => boolean;
  /** True when `node` holds the resolved path being checked. */
  readonly holdsResolved: (node: TSESTree.Node) => boolean;
  /** True when the input under test cannot reach `node`, a base. */
  readonly fixedBase: (node: TSESTree.Node) => boolean;
  /** True for a call to a configured guard that takes the path (`isInside(base, full)`). */
  readonly isGuardCall?: (node: TSESTree.Node) => boolean;
}

/** The value a wrapper node keeps (a type wrapper, `await`, an optional chain), or the node itself when it is not one. */
function peelOnce(node: TSESTree.Node): TSESTree.Node {
  switch (node.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
    case AST_NODE_TYPES.ChainExpression:
      return node.expression;
    case AST_NODE_TYPES.AwaitExpression:
      return node.argument;
    default:
      return node;
  }
}

/** Peels type wrappers, `await` and optional chains, which keep the value. */
function peel(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  for (let inner = peelOnce(current); inner !== current; inner = peelOnce(current)) {
    current = inner;
  }
  return current;
}

function memberName(member: TSESTree.MemberExpression): string | null {
  if (!member.computed && member.property.type === AST_NODE_TYPES.Identifier) {
    return member.property.name;
  }
  return member.property.type === AST_NODE_TYPES.Literal && typeof member.property.value === 'string'
    ? member.property.value
    : null;
}

/** The initializer of a `const`, or of a `let` written only by its declaration, else null. */
export function singleInitializer(node: TSESTree.Identifier, sourceCode: SourceCode): TSESTree.Expression | null {
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
  const def = variable?.defs[0];
  if (
    variable == null ||
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init == null ||
    variable.references.some((reference) => reference.isWrite() && reference.init !== true)
  ) {
    return null;
  }
  return def.node.init;
}

/** True when `node` names the global `name`, not a local binding that shadows it. */
function isGlobalName(node: TSESTree.Node, name: string, sourceCode: SourceCode): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier || node.name !== name) {
    return false;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
  return variable === null || variable.defs.length === 0;
}

const LOOPS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** A statement list whose statements run in the order they are written. */
type StatementList = TSESTree.BlockStatement | TSESTree.Program;

function isStatementList(node: TSESTree.Node): node is StatementList {
  return node.type === AST_NODE_TYPES.BlockStatement || node.type === AST_NODE_TYPES.Program;
}

/**
 * True when code in `block` can write a binding without a reference the scope
 * analysis shows: it names `eval`, has a `with`, or reads `arguments` (which
 * aliases the parameters of a sloppy function).
 */
function hidesWrites(block: TSESTree.Node, sourceCode: SourceCode): boolean {
  return walkSome(
    block,
    sourceCode.visitorKeys,
    (node) =>
      node.type === AST_NODE_TYPES.WithStatement ||
      (node.type === AST_NODE_TYPES.Identifier && (node.name === 'eval' || node.name === 'arguments')),
  );
}

/**
 * True when a write to `variable` can only run after the expression `at` has
 * been evaluated, so `at` never sees it. Text order is not run order (a
 * `switch` evaluates a later `case` test before an earlier `default` body, an
 * initializer runs before the pattern default beside it), so this holds only
 * for the one shape where it can be shown:
 *
 *  - the binding belongs to the function that evaluates `at` (each call has
 *    its own), and the write sits in that same function, not in a closure
 *    (which may be called while `at` runs);
 *  - `at` and the write sit in two different statements of one block (or of
 *    the program), the write's statement after the other: a block runs its
 *    statements in order, and the earlier one is finished, `at` included,
 *    before the later one starts;
 *  - no loop around that block, which would run the earlier statement again
 *    after the write;
 *  - nothing in the function can write a binding unseen (`eval`, `with`,
 *    `arguments`).
 *
 * Anything else counts as a write that `at` may see: a write in the statement
 * that holds `at`, in a `case` test, in a `finally`, in a branch that is not a
 * later statement of a shared block. A binding of a script's global scope is
 * never judged this way: other scripts can write it.
 */
function writeRunsOnlyAfter(
  reference: TSESLint.Scope.Reference,
  variable: Variable,
  at: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const owner = variable.scope.variableScope;
  if (
    owner.type === 'global' ||
    reference.from.variableScope !== owner ||
    sourceCode.getScope(at).variableScope !== owner
  ) {
    return false;
  }
  const write = reference.identifier;
  // The innermost block that holds both, and the statement of it that holds `at`.
  let earlier: TSESTree.Node = at;
  let list: StatementList | null = null;
  for (let parent = at.parent; parent != null; earlier = parent, parent = parent.parent) {
    if (isStatementList(parent) && parent.range[0] <= write.range[0] && parent.range[1] >= write.range[1]) {
      list = parent;
      break;
    }
    if (isFunctionNode(parent)) {
      return false;
    }
  }
  if (list === null) {
    return false;
  }
  const body: readonly TSESTree.Node[] = list.body;
  const later = body.find((statement) => statement.range[0] <= write.range[0] && statement.range[1] >= write.range[1]);
  if (later === undefined || later === earlier || body.indexOf(later) <= body.indexOf(earlier)) {
    return false;
  }
  // A loop around the block runs the earlier statement again after the write.
  for (let node: TSESTree.Node | undefined = list; node != null && !isFunctionNode(node); node = node.parent) {
    if (LOOPS.has(node.type)) {
      return false;
    }
  }
  return !hidesWrites(owner.block, sourceCode);
}

/**
 * True when a `let` or `var` can be assigned without a reference the scope
 * analysis shows: its function or module calls `eval` directly, or has a
 * `with`. A `const` cannot be assigned that way. A parameter stays a fixed
 * base, so `arguments` (which aliases parameters) is not consulted here; it
 * still stops a later write from being proved to run after the test.
 */
function hiddenAssignment(variable: Variable, sourceCode: SourceCode): boolean {
  if (variable.defs.length !== 1) {
    return false;
  }
  const def = variable.defs[0];
  if (def?.type !== 'Variable' || (def.parent.kind !== 'let' && def.parent.kind !== 'var')) {
    return false;
  }
  return walkSome(
    variable.scope.variableScope.block,
    sourceCode.visitorKeys,
    (node) =>
      node.type === AST_NODE_TYPES.WithStatement ||
      (node.type === AST_NODE_TYPES.Identifier && node.name === 'eval'),
  );
}

/** True when `reference` writes, updates or deletes a member of what it holds, at any depth. */
function isMemberWriteReference(reference: TSESLint.Scope.Reference): boolean {
  let value: TSESTree.Node = reference.identifier;
  for (let parent: TSESTree.Node | undefined = value.parent; parent != null; value = parent, parent = parent.parent) {
    if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === value) {
      if (isWriteTarget(parent)) {
        return true;
      }
      continue;
    }
    if (peelOnce(parent) !== value || parent.type === AST_NODE_TYPES.AwaitExpression) {
      return false;
    }
  }
  return false;
}

/** True when some write other than the declaration can reach `at` (every write, when `at` is null). */
function hasWriteBefore(variable: Variable, at: TSESTree.Node | null, sourceCode: SourceCode): boolean {
  if (hiddenAssignment(variable, sourceCode)) {
    return true;
  }
  return variable.references.some(
    (reference) =>
      ((reference.isWrite() && reference.init !== true) || isMemberWriteReference(reference)) &&
      (at === null || !writeRunsOnlyAfter(reference, variable, at, sourceCode)),
  );
}

/**
 * The initializer a name still holds when `at` is evaluated: that of a
 * `const`, or of a `let` or `var` declared once whose other writes can only
 * run after `at` (see `writeRunsOnlyAfter`). Null for anything else.
 */
function initializerAt(
  node: TSESTree.Identifier,
  sourceCode: SourceCode,
  at: TSESTree.Node | null,
): TSESTree.Expression | null {
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
  const def = variable?.defs[0];
  if (
    variable == null ||
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init == null ||
    hasWriteBefore(variable, at, sourceCode)
  ) {
    return null;
  }
  return def.node.init;
}

/** Resolves the initializer expression for a destructured binding when its pattern and initializer match. */
function destructuredValue(
  def: Variable['defs'][number],
  sourceCode: SourceCode,
  at: TSESTree.Node | null,
): TSESTree.Expression | null {
  if (def.type !== 'Variable' || def.node.init == null || def.node.id.type === AST_NODE_TYPES.Identifier) {
    return null;
  }
  type Step =
    | { readonly kind: 'array'; readonly index: number }
    | { readonly kind: 'object'; readonly key: string }
    | { readonly kind: 'default'; readonly right: TSESTree.Expression };
  const steps: Step[] = [];
  let child: TSESTree.Node = def.name;
  for (let parent: TSESTree.Node | undefined = child.parent; parent != null; child = parent, parent = parent.parent) {
    if (parent.type === AST_NODE_TYPES.ArrayPattern) {
      const index = parent.elements.indexOf(child as TSESTree.DestructuringPattern);
      if (index === -1) {
        return null;
      }
      steps.push({ kind: 'array', index });
    } else if (parent.type === AST_NODE_TYPES.Property && parent.parent.type === AST_NODE_TYPES.ObjectPattern) {
      if (parent.value !== child || parent.computed) {
        return null;
      }
      const key =
        parent.key.type === AST_NODE_TYPES.Identifier
          ? parent.key.name
          : parent.key.type === AST_NODE_TYPES.Literal
            ? String(parent.key.value)
            : null;
      if (key === null) {
        return null;
      }
      steps.push({ kind: 'object', key });
      child = parent;
      parent = parent.parent;
    } else if (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === child) {
      steps.push({ kind: 'default', right: parent.right });
    } else {
      return null;
    }
    if (parent === def.node.id) {
      break;
    }
  }
  let current: TSESTree.Expression | null = def.node.init;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step === undefined) {
      return null;
    }
    if (step.kind === 'default') {
      const isUndefined =
        current === null ||
        (peel(current).type === AST_NODE_TYPES.Identifier && (peel(current) as TSESTree.Identifier).name === 'undefined');
      if (isUndefined) {
        current = step.right;
      }
      continue;
    }
    if (current === null) {
      return null;
    }
    let resolved: TSESTree.Node = peel(current);
    for (let hops = 0; resolved.type === AST_NODE_TYPES.Identifier && hops < MAX_DEPTH; hops += 1) {
      const next = initializerAt(resolved, sourceCode, at);
      if (next === null) {
        break;
      }
      resolved = peel(next);
    }
    if (step.kind === 'array') {
      if (
        resolved.type !== AST_NODE_TYPES.ArrayExpression ||
        resolved.elements.slice(0, step.index + 1).some((el) => el?.type === AST_NODE_TYPES.SpreadElement)
      ) {
        return null;
      }
      const elem = resolved.elements[step.index] ?? null;
      if (elem?.type === AST_NODE_TYPES.SpreadElement) {
        return null;
      }
      current = elem;
    } else {
      if (
        resolved.type !== AST_NODE_TYPES.ObjectExpression ||
        resolved.properties.some((prop) => plainPropertyKey(prop) === null)
      ) {
        return null;
      }
      const matching = resolved.properties.filter((prop) => plainPropertyKey(prop) === step.key);
      const last = matching.at(-1);
      if (last === undefined) {
        current = null;
      } else if (last.type === AST_NODE_TYPES.Property) {
        current = last.value as TSESTree.Expression;
      } else {
        return null;
      }
    }
  }
  return current;
}
/** `process.cwd()`. */
export function isProcessCwd(raw: TSESTree.Node, sourceCode: SourceCode): boolean {
  const node = peel(raw);
  if (node.type !== AST_NODE_TYPES.CallExpression || node.arguments.length > 0) {
    return false;
  }
  const callee = peel(node.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    memberName(callee) === 'cwd' &&
    isGlobalName(peel(callee.object), 'process', sourceCode)
  );
}

/** `path` functions whose result is built only from their arguments (and the working directory). */
const PATH_COMBINERS: ReadonlySet<string> = new Set(['join', 'resolve', 'normalize']);

/** True for text every path of interest is under: every segment is empty or `.` (`''`, `'.'`, `'/'`, `'./'`). */
function isBroadText(text: string): boolean {
  return text.split(/[\\/]/u).every((segment) => segment === '' || segment === '.');
}

/**
 * True for a base every path of interest is under: a string of separators
 * only, `''` or `'.'` (the working directory for `relative`), `path.sep`,
 * `process.cwd()`, and anything built only from such parts: a template or a
 * `+` of them (`` `${process.cwd()}` ``, `process.cwd() + '/'`), or
 * `path.join` / `path.resolve` / `path.normalize` of them (`path.join()` is
 * `'.'`, `path.resolve()` and `path.resolve('.')` are the working directory).
 * With `at`, a name is also read through a `let` whose other writes can only
 * run after `at` (see `initializerAt`).
 */
export function isBroadBase(
  raw: TSESTree.Node,
  context: PathContainmentContext,
  depth = 0,
  at: TSESTree.Node | null = null,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const broad = (part: TSESTree.Node): boolean => isBroadBase(part, context, depth + 1, at);
  const node = peel(raw);
  if (node.type === AST_NODE_TYPES.Literal) {
    return typeof node.value === 'string' && isBroadText(node.value);
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    // Parts that each confine nothing may still add up to `..`; calling that broad only adds a report.
    return (
      node.quasis.every((quasi) => isBroadText(quasi.value.cooked ?? 'x')) && node.expressions.every(broad)
    );
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return broad(node.left) && broad(node.right);
  }
  if (context.isPathSep(node) || isProcessCwd(node, context.sourceCode)) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.CallExpression) {
    const fn = context.pathFunction(node.callee);
    return (
      fn !== null &&
      PATH_COMBINERS.has(fn) &&
      // `normalize()` with no argument throws; `join()` and `resolve()` name the working directory.
      (fn !== 'normalize' || node.arguments.length > 0) &&
      node.arguments.every((arg) => arg.type !== AST_NODE_TYPES.SpreadElement && broad(arg))
    );
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node);
    const def = variable?.defs[0];
    const loop = variable != null && variable.defs.length === 1 && def !== undefined ? loopHead(def) : null;
    // A `for...of` binds each element. One broad element makes the name broad.
    if (loop?.type === AST_NODE_TYPES.ForOfStatement) {
      let list = peel(loop.right);
      if (list.type === AST_NODE_TYPES.Identifier) {
        const listInit = initializerAt(list, context.sourceCode, at);
        if (listInit !== null) {
          list = peel(listInit);
        }
      }
      if (list.type === AST_NODE_TYPES.ArrayExpression) {
        return list.elements.some(
          (element) => element !== null && element.type !== AST_NODE_TYPES.SpreadElement && broad(element),
        );
      }
    }
    const init =
      initializerAt(node, context.sourceCode, at) ??
      (variable != null &&
      variable.defs.length === 1 &&
      def !== undefined &&
      !hasWriteBefore(variable, at, context.sourceCode)
        ? destructuredValue(def, context.sourceCode, at)
        : null);
    return init !== null && broad(init);
  }
  return false;
}

/**
 * True for a string that is a base followed by a separator: `base + sep`,
 * `` `${base}/` ``, `'/srv/app/'`. A separator alone (`sep`, `'/'`) is not:
 * every absolute path starts with it.
 */
export function endsInSeparator(
  raw: TSESTree.Node,
  context: PathContainmentContext,
  whole = true,
  depth = 0,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const node = peel(raw);
  if (context.isPathSep(node)) {
    return !whole;
  }
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value.length > (whole ? 1 : 0) && /[\\/]$/u.test(node.value);
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    const tail = node.quasis.at(-1)?.value.cooked ?? '';
    const last = node.expressions.at(-1);
    const sepAtEnd = tail !== '' ? /[\\/]$/u.test(tail) : last !== undefined && context.isPathSep(last);
    // Text before the separator: an earlier expression, or literal text.
    const head = node.quasis
      .map((quasi) => quasi.value.cooked ?? '')
      .join('')
      .replace(/[\\/]$/u, '');
    const before = node.expressions.length - (tail === '' ? 1 : 0) > 0 || head !== '';
    return sepAtEnd && (before || !whole);
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    const left = peel(node.left);
    const emptyLeft =
      (left.type === AST_NODE_TYPES.Literal && left.value === '') ||
      (left.type === AST_NODE_TYPES.TemplateLiteral &&
        left.expressions.length === 0 &&
        left.quasis[0]?.value.cooked === '');
    return !emptyLeft && endsInSeparator(node.right, context, false, depth + 1);
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const init = singleInitializer(node, context.sourceCode);
    return init !== null && endsInSeparator(init, context, whole, depth + 1);
  }
  return false;
}

/** The base text before the trailing separator of a `startsWith` argument (`base` in `base + sep`). */
function baseBeforeSeparator(raw: TSESTree.Node, context: PathContainmentContext, depth = 0): TSESTree.Node | null {
  if (depth > MAX_DEPTH) {
    return null;
  }
  const node = peel(raw);
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return node.left;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length >= 1 &&
    node.quasis.slice(0, -1).every((quasi) => quasi.value.cooked === '')
  ) {
    const tail = node.quasis.at(-1)?.value.cooked ?? '';
    // `${base}/` or `${base}${sep}`: the base is the first expression.
    if (/^[\\/]$/u.test(tail) || (tail === '' && node.expressions.length === 2)) {
      return node.expressions[0] ?? null;
    }
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const init = singleInitializer(node, context.sourceCode);
    return init === null ? null : baseBeforeSeparator(init, context, depth + 1);
  }
  return null;
}

/** `x.<method>(arg)` as its receiver and argument, else null. */
function methodCall(raw: TSESTree.Node, method: string): { receiver: TSESTree.Node; arg: TSESTree.Node } | null {
  const node = peel(raw);
  if (node.type !== AST_NODE_TYPES.CallExpression || node.arguments.length !== 1) {
    return null;
  }
  const callee = peel(node.callee);
  const arg = node.arguments[0];
  return callee.type === AST_NODE_TYPES.MemberExpression &&
    memberName(callee) === method &&
    arg !== undefined &&
    arg.type !== AST_NODE_TYPES.SpreadElement
    ? { receiver: callee.object, arg }
    : null;
}

/**
 * True when a default or a computed key of `pattern` may hold another value
 * by `at`. The names the pattern binds are not reads. A pattern shape the
 * walk cannot read is unsettled.
 */
function patternDefaultUnsettled(
  pattern: TSESTree.Node,
  context: PathContainmentContext,
  at: TSESTree.Node,
  seen: Set<Variable>,
  depth: number,
): boolean {
  switch (pattern.type) {
    case AST_NODE_TYPES.AssignmentPattern:
      return (
        hasUnsettledWrite(pattern.right, context, at, seen, depth + 1) ||
        patternDefaultUnsettled(pattern.left, context, at, seen, depth)
      );
    case AST_NODE_TYPES.RestElement:
      return patternDefaultUnsettled(pattern.argument, context, at, seen, depth);
    case AST_NODE_TYPES.ArrayPattern:
      return pattern.elements.some(
        (element) => element !== null && patternDefaultUnsettled(element, context, at, seen, depth),
      );
    case AST_NODE_TYPES.ObjectPattern:
      return pattern.properties.some((property) => {
        if (property.type === AST_NODE_TYPES.RestElement) {
          return patternDefaultUnsettled(property, context, at, seen, depth);
        }
        return (
          patternDefaultUnsettled(property.value, context, at, seen, depth) ||
          (property.computed && hasUnsettledWrite(property.key, context, at, seen, depth + 1))
        );
      });
    case AST_NODE_TYPES.Identifier:
      return false;
    default:
      return true;
  }
}

/**
 * The `for...of` / `for...in` whose head declares `def` as a plain name.
 * The binding has no initializer of its own: the collection is `loop.right`.
 */
function loopHead(def: Variable['defs'][number]): TSESTree.ForInStatement | TSESTree.ForOfStatement | null {
  if (def.type !== 'Variable' || def.node.id.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const loop = def.parent.parent;
  if (
    (loop?.type !== AST_NODE_TYPES.ForInStatement && loop?.type !== AST_NODE_TYPES.ForOfStatement) ||
    loop.left !== def.parent
  ) {
    return null;
  }
  return loop;
}

/**
 * A destructuring declaration aliases its initializer (`const [b] = [a]`,
 * `const { b } = { b: a }`). `initializerAt` only reads a plain name, so the
 * initializer is followed here. No initializer, or a pattern the walk cannot
 * read, is not settled. A `for...of` or `for...in` variable is followed
 * through the collection it walks. Any other plain name, a parameter and an
 * import stay as they are: this returns false for them.
 */
function unsettledDestructure(
  variable: Variable,
  context: PathContainmentContext,
  at: TSESTree.Node,
  seen: Set<Variable>,
  depth: number,
): boolean {
  if (variable.defs.length !== 1) {
    return false;
  }
  const def = variable.defs[0];
  if (def === undefined || def.type !== 'Variable') {
    return false;
  }
  const loop = loopHead(def);
  if (loop !== null) {
    seen.add(variable);
    return hasUnsettledWrite(loop.right, context, at, seen, depth + 1);
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    return false;
  }
  seen.add(variable);
  if (patternDefaultUnsettled(def.node.id, context, at, seen, depth)) {
    return true;
  }
  if (def.node.init == null) {
    return true;
  }
  return hasUnsettledWrite(def.node.init, context, at, seen, depth + 1);
}

/**
 * True when a name inside `raw`, or a name its initializer still holds when
 * `at` is evaluated, may hold another value by then. A write that can only
 * run after `at` does not count. The initializer lives on the declaration,
 * not inside `raw`, so a name is followed there too (`const b = a` when `a`
 * is written, and a destructured alias of `a`). Past the depth cap the
 * answer is that it may: an unknown base is not a base.
 */
function hasUnsettledWrite(
  raw: TSESTree.Node,
  context: PathContainmentContext,
  at: TSESTree.Node,
  seen: Set<Variable>,
  depth: number,
): boolean {
  if (depth > MAX_DEPTH) {
    return true;
  }
  const { sourceCode } = context;
  return walkSome(raw, sourceCode.visitorKeys, (node) => {
    if (node.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const parent = node.parent;
    // `path.sep`: the property name is not a binding.
    if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.property === node && !parent.computed) {
      return false;
    }
    if (isWrittenName(node, sourceCode, at)) {
      return true;
    }
    const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
    if (variable === null || seen.has(variable)) {
      return false;
    }
    const init = initializerAt(node, sourceCode, at);
    if (init === null) {
      return unsettledDestructure(variable, context, at, seen, depth);
    }
    seen.add(variable);
    return hasUnsettledWrite(init, context, at, seen, depth + 1);
  });
}

/**
 * True when `raw` is a base the input cannot pick and that is not every path,
 * as it is when `at` is evaluated. A binding with a write that can still run
 * before `at` ends is not that base, whatever the write stores.
 */
function acceptsBase(raw: TSESTree.Node, context: PathContainmentContext, at: TSESTree.Node): boolean {
  if (hasUnsettledWrite(raw, context, at, new Set(), 0)) {
    return false;
  }
  return context.fixedBase(raw) && !isBroadBase(raw, context, 0, at);
}

/** `resolved.startsWith(base + sep)`, with a base the input does not pick and that is not every path. */
export function isStartsWithBase(term: TSESTree.Node, context: PathContainmentContext): boolean {
  const call = methodCall(term, 'startsWith');
  if (call === null || !context.holdsResolved(call.receiver) || !endsInSeparator(call.arg, context)) {
    return false;
  }
  // The base as it is when the test runs: a write that can only run later still leaves the initializer.
  const at = expressionRoot(peel(term));
  if (!acceptsBase(call.arg, context, at)) {
    return false;
  }
  const base = baseBeforeSeparator(call.arg, context);
  return base === null || !isBroadBase(base, context, 0, at);
}

function isGuard(term: TSESTree.Node, context: PathContainmentContext): boolean {
  return context.isGuardCall?.(peel(term)) === true;
}

const VARYING: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.AssignmentExpression,
  AST_NODE_TYPES.AwaitExpression,
  AST_NODE_TYPES.CallExpression,
  AST_NODE_TYPES.MemberExpression,
  AST_NODE_TYPES.NewExpression,
  AST_NODE_TYPES.TaggedTemplateExpression,
  AST_NODE_TYPES.UpdateExpression,
  AST_NODE_TYPES.YieldExpression,
]);

/** Names the global object goes by. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self', 'frames']);

/** Globals that run code in the global scope. */
const GLOBAL_CODE: ReadonlySet<string> = new Set(['eval', 'Function']);

/** The global names a file may write through the global object: `all` when it cannot be read which. */
interface GlobalWrites {
  readonly all: boolean;
  readonly names: ReadonlySet<string>;
}

const GLOBAL_WRITES = new WeakMap<TSESTree.Program, GlobalWrites>();

/** True when `node` is the target of an assignment, an update, a `delete` or a destructuring. */
function isWriteTarget(node: TSESTree.Node): boolean {
  const parent = node.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return parent.left === node;
    case AST_NODE_TYPES.UpdateExpression:
      return true;
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === 'delete';
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return true;
    case AST_NODE_TYPES.Property:
      return parent.value === node && parent.parent.type === AST_NODE_TYPES.ObjectPattern;
    default:
      return false;
  }
}

/** True for a `this` that may be the global object: one outside every class member. */
function mayBeGlobalThis(node: TSESTree.ThisExpression): boolean {
  for (let current: TSESTree.Node | undefined = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.MethodDefinition ||
      current.type === AST_NODE_TYPES.PropertyDefinition ||
      current.type === AST_NODE_TYPES.AccessorProperty ||
      current.type === AST_NODE_TYPES.StaticBlock
    ) {
      return false;
    }
  }
  return true;
}

/**
 * What a file writes on the global object, where a global variable is a
 * property: `globalThis.NAME = x`, `window.NAME++`, `delete global.NAME`, a
 * destructuring into it. A write under a key that is not fixed
 * (`globalThis[key] = x`) may write any name, and so may every use of the
 * global object that is not on the short list of reads: handed to a call,
 * spread or stored (`Object.assign(globalThis, o)`), one side of `||`, `??`
 * or `?:` (`(w || globalThis).NAME = x`), a default value. The list of reads:
 * a member under a fixed key that is not written (`window.location`,
 * `globalThis.fetch(url)`), `typeof window`, a comparison, and a `const`
 * that holds it, which is followed the same way
 * (`const g = globalThis; g.NAME = x`).
 *
 * A `this` outside a class may be the global object (at the top of a script,
 * in a plain function called without a receiver): its member writes count,
 * also through a `const self = this`, but handing it on does not
 * (`EventEmitter.call(this)`), since it is the global object only by accident.
 */
function globalWrites(sourceCode: SourceCode): GlobalWrites {
  const cached = GLOBAL_WRITES.get(sourceCode.ast);
  if (cached !== undefined) {
    return cached;
  }
  const names = new Set<string>();
  const followed = new Set<Variable>();
  let all = false;
  const visit = (object: TSESTree.Node, certain: boolean): void => {
    let value = object;
    for (
      let parent: TSESTree.Node | undefined = value.parent;
      parent != null && parent.type !== AST_NODE_TYPES.AwaitExpression && peelOnce(parent) === value;
      parent = value.parent
    ) {
      value = parent;
    }
    const parent = value.parent;
    if (parent == null) {
      return;
    }
    if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === value) {
      const key = memberName(parent);
      if (key !== null && GLOBAL_OBJECTS.has(key)) {
        visit(parent, certain);
      } else if (isWriteTarget(parent)) {
        if (key === null) {
          all = true;
        } else {
          names.add(key);
        }
      }
      return;
    }
    // `const g = globalThis`: every use of `g` is a use of the global object.
    if (
      parent.type === AST_NODE_TYPES.VariableDeclarator &&
      parent.init === value &&
      parent.id.type === AST_NODE_TYPES.Identifier
    ) {
      const variable = sourceCode.getDeclaredVariables(parent)[0];
      if (variable === undefined || variable.defs.length !== 1) {
        all = all || certain;
        return;
      }
      if (!followed.has(variable)) {
        followed.add(variable);
        for (const reference of variable.references) {
          if (reference.isRead()) {
            visit(reference.identifier, certain);
          }
        }
      }
      return;
    }
    // Reading it as a value writes nothing: `typeof window`, a comparison.
    const onlyRead =
      (parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'typeof') ||
      (parent.type === AST_NODE_TYPES.BinaryExpression &&
        ['===', '!==', '==', '!=', 'in', 'instanceof'].includes(parent.operator));
    // Any other use may hand the global object on to code that writes it: `(w || globalThis).NAME = x`,
    // `cond ? globalThis : other`, a default value, an argument, a stored copy.
    if (!onlyRead && certain) {
      all = true;
    }
  };
  const globalScope = sourceCode.scopeManager?.globalScope ?? null;
  const unresolved = globalScope === null ? [] : globalScope.through;
  const undeclared =
    globalScope === null
      ? []
      : globalScope.variables.filter((variable) => variable.defs.length === 0).flatMap((variable) => variable.references);
  for (const reference of [...unresolved, ...undeclared]) {
    if (reference.identifier.type !== AST_NODE_TYPES.Identifier) {
      continue;
    }
    if (GLOBAL_OBJECTS.has(reference.identifier.name)) {
      visit(reference.identifier, true);
    } else if (GLOBAL_CODE.has(reference.identifier.name)) {
      // `(0, eval)('this')`, `Function('return this')()`: code in the global scope, and a way to the global object.
      all = true;
    }
  }
  walkSome(sourceCode.ast, sourceCode.visitorKeys, (node) => {
    if (node.type === AST_NODE_TYPES.ThisExpression && mayBeGlobalThis(node)) {
      visit(node, false);
    }
    return false;
  });
  const result: GlobalWrites = { all, names };
  GLOBAL_WRITES.set(sourceCode.ast, result);
  return result;
}

/** True when the file may write the global variable `name` through the global object. */
function isWrittenOnGlobalObject(name: string, sourceCode: SourceCode): boolean {
  const writes = globalWrites(sourceCode);
  return writes.all || writes.names.has(name);
}

/**
 * True for a name that may hold another value from one read to the next
 * while `at` is evaluated: a binding written after its declaration (also
 * inside a closure) by a write that can run before `at` ends, a binding
 * declared more than once, or a global some code in the file writes, by name
 * or through the global object (`globalThis.NAME = x`).
 */
function isWrittenName(node: TSESTree.Identifier, sourceCode: SourceCode, at: TSESTree.Node): boolean {
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
  if (variable === null) {
    let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(node);
    while (scope?.upper != null) {
      scope = scope.upper;
    }
    return (
      (scope?.through.some((reference) => reference.identifier.name === node.name && reference.isWrite()) ?? true) ||
      isWrittenOnGlobalObject(node.name, sourceCode)
    );
  }
  if (variable.defs.length > 1) {
    return true;
  }
  // A global variable (declared by the environment, or by a `var` or a function at the top of a script) is a property of the global object.
  if (variable.scope.type === 'global' && isWrittenOnGlobalObject(node.name, sourceCode)) {
    return true;
  }
  return hasWriteBefore(variable, at, sourceCode);
}

/** `path` functions that return a string or a boolean. */
const PRIMITIVE_PATH_FUNCTIONS: ReadonlySet<string> = new Set([
  'join',
  'resolve',
  'normalize',
  'basename',
  'dirname',
  'extname',
  'relative',
  'format',
  'toNamespacedPath',
  'isAbsolute',
  'matchesGlob',
]);
/** Names every CommonJS module has as strings. */
const MODULE_STRINGS: ReadonlySet<string> = new Set(['__dirname', '__filename']);
/** `import.meta` members that are strings. */
const META_STRINGS: ReadonlySet<string> = new Set(['dirname', 'filename', 'url']);
/** Functions that return a string (or a boolean), by module and export path. */
const STRING_FUNCTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['path', PRIMITIVE_PATH_FUNCTIONS],
  ['os', new Set(['tmpdir', 'homedir', 'hostname', 'platform', 'type', 'arch', 'release'])],
  ['url', new Set(['fileURLToPath'])],
  ['electron', new Set(['app.getPath', 'app.getAppPath', 'app.getName', 'app.getVersion'])],
]);

/** The module a `require('<name>')` call or an `import('<name>')` loads, without `node:`, else null. */
function requiredModule(raw: TSESTree.Node, sourceCode: SourceCode): string | null {
  const node = peel(raw);
  const source =
    node.type === AST_NODE_TYPES.CallExpression &&
    isGlobalName(node.callee, 'require', sourceCode) &&
    node.arguments.length === 1
      ? node.arguments[0]
      : null;
  return source?.type === AST_NODE_TYPES.Literal && typeof source.value === 'string'
    ? source.value.replace(/^node:/u, '')
    : null;
}

/** True when some member of what `variable` holds, at any depth, is written, updated or deleted through it. */
function hasMemberWrite(variable: Variable): boolean {
  return variable.references.some(isMemberWriteReference);
}

/**
 * What an expression is bound to in another module, by its import and not by
 * its text: `tmpdir` for `os.tmpdir` after `import os from 'node:os'`,
 * `app.getPath` for `app.getPath` after `import { app } from 'electron'` or
 * `const { app } = require('electron')` (the global `require`, not a local
 * function of that name). Null for anything else: a local binding, a
 * parameter, a name written after its declaration, and a module binding the
 * file writes a member of (`os.tmpdir = () => x`).
 */
function moduleExport(raw: TSESTree.Node, sourceCode: SourceCode, depth = 0): { module: string; path: string } | null {
  if (depth > MAX_DEPTH) {
    return null;
  }
  const node = peel(raw);
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    const name = memberName(node);
    const owner = name === null ? null : moduleExport(node.object, sourceCode, depth + 1);
    return owner === null || name === null
      ? null
      : { module: owner.module, path: owner.path === '' ? name : `${owner.path}.${name}` };
  }
  const required = requiredModule(node, sourceCode);
  if (required !== null) {
    return { module: required, path: '' };
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
  const def = variable?.defs[0];
  // A module the file patches (`os.tmpdir = () => x`) is not the real one any more.
  if (variable == null || variable.defs.length !== 1 || def === undefined || hasMemberWrite(variable)) {
    return null;
  }
  if (def.type === 'ImportBinding') {
    if (def.parent.type !== AST_NODE_TYPES.ImportDeclaration) {
      return null;
    }
    const module = def.parent.source.value.replace(/^node:/u, '');
    if (def.node.type !== AST_NODE_TYPES.ImportSpecifier) {
      return { module, path: '' };
    }
    return {
      module,
      path: def.node.imported.type === AST_NODE_TYPES.Identifier ? def.node.imported.name : String(def.node.imported.value),
    };
  }
  if (
    def.type !== 'Variable' ||
    def.node.init == null ||
    variable.references.some((reference) => reference.isWrite() && reference.init !== true)
  ) {
    return null;
  }
  const init = moduleExport(def.node.init, sourceCode, depth + 1);
  if (init === null || def.node.id.type === AST_NODE_TYPES.Identifier) {
    return init;
  }
  // `const { app } = require('electron')`, `const { tmpdir: tmp } = os`: one level of an object pattern.
  if (def.node.id.type !== AST_NODE_TYPES.ObjectPattern) {
    return null;
  }
  for (const property of def.node.id.properties) {
    if (property.type === AST_NODE_TYPES.Property && property.value === def.name && !property.computed) {
      const key =
        property.key.type === AST_NODE_TYPES.Identifier
          ? property.key.name
          : property.key.type === AST_NODE_TYPES.Literal
            ? String(property.key.value)
            : null;
      return key === null ? null : { module: init.module, path: init.path === '' ? key : `${init.path}.${key}` };
    }
  }
  return null;
}

/** `process.env.NAME`: a string, or `undefined` when unset. */
function isProcessEnvMember(node: TSESTree.MemberExpression, sourceCode: SourceCode): boolean {
  const owner = peel(node.object);
  return (
    owner.type === AST_NODE_TYPES.MemberExpression &&
    memberName(owner) === 'env' &&
    isGlobalName(peel(owner.object), 'process', sourceCode)
  );
}

/**
 * True when the value of `raw` is a primitive (a string, a number, a boolean,
 * `null`, `undefined`), so converting it to a string later runs no author
 * code: a literal that is not a regex, a template, an operator result, a
 * `path` function that returns a string, `String(x)`, `process.cwd()`,
 * `process.env.NAME`, `path.sep`, `__dirname`, `import.meta.dirname`, a
 * function known to return a string when its callee is bound to the real
 * module (`os.tmpdir()`, `os.homedir()`, `fileURLToPath(...)`, Electron's
 * `app.getPath(...)`), and a `const` (or a `let` never written) initialised
 * to one of those. An object, an array, a parameter, an import of unknown
 * type, any other call or member read is not known to be one.
 */
function isPrimitiveValued(raw: TSESTree.Node, context: PathContainmentContext, depth = 0): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const next = (node: TSESTree.Node): boolean => isPrimitiveValued(node, context, depth + 1);
  // Type wrappers and optional chains only: an awaited value may be anything.
  let node = raw;
  while (node.type !== AST_NODE_TYPES.AwaitExpression && peelOnce(node) !== node) {
    node = peelOnce(node);
  }
  switch (node.type) {
    case AST_NODE_TYPES.Literal:
      return !('regex' in node);
    case AST_NODE_TYPES.TemplateLiteral:
    case AST_NODE_TYPES.BinaryExpression:
    case AST_NODE_TYPES.UnaryExpression:
    case AST_NODE_TYPES.UpdateExpression:
      return true;
    case AST_NODE_TYPES.ConditionalExpression:
      return next(node.consequent) && next(node.alternate);
    case AST_NODE_TYPES.LogicalExpression:
      return next(node.left) && next(node.right);
    case AST_NODE_TYPES.SequenceExpression: {
      const last = node.expressions.at(-1);
      return last !== undefined && next(last);
    }
    case AST_NODE_TYPES.CallExpression: {
      const fn = context.pathFunction(node.callee);
      if (
        (fn !== null && PRIMITIVE_PATH_FUNCTIONS.has(fn)) ||
        isProcessCwd(node, context.sourceCode) ||
        isGlobalName(peel(node.callee), 'String', context.sourceCode)
      ) {
        return true;
      }
      const bound = moduleExport(node.callee, context.sourceCode);
      return bound !== null && STRING_FUNCTIONS.get(bound.module)?.has(bound.path) === true;
    }
    case AST_NODE_TYPES.MemberExpression:
      return (
        context.isPathSep(node) ||
        isProcessEnvMember(node, context.sourceCode) ||
        (node.object.type === AST_NODE_TYPES.MetaProperty && META_STRINGS.has(memberName(node) ?? ''))
      );
    case AST_NODE_TYPES.Identifier: {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node);
      if (variable === null || variable.defs.length === 0) {
        return MODULE_STRINGS.has(node.name) || node.name === 'undefined';
      }
      const init = singleInitializer(node, context.sourceCode);
      return init !== null && next(init);
    }
    default:
      return false;
  }
}

/** How a parent passes the "this value is converted" state down to `child`. */
function isConvertedBy(parent: TSESTree.Node, child: TSESTree.Node, converted: boolean): boolean {
  switch (parent.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
    case AST_NODE_TYPES.ChainExpression:
    case AST_NODE_TYPES.LogicalExpression:
    case AST_NODE_TYPES.SequenceExpression:
      return converted;
    case AST_NODE_TYPES.ConditionalExpression:
      // The test is only read as a boolean, which runs no code.
      return child === parent.test ? false : converted;
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator !== '!' && parent.operator !== 'typeof' && parent.operator !== 'void';
    case AST_NODE_TYPES.BinaryExpression:
      return parent.operator !== '===' && parent.operator !== '!==';
    default:
      // A template, an array, an object, a spread: the value is converted or held, not passed on as it is.
      return true;
  }
}

/**
 * True when evaluating `node` twice while `at` is evaluated may give two
 * values: it calls, awaits or writes something, reads a member (which may be
 * a getter, or written between the reads), reads a name that may be written
 * in between (see `isWrittenName`), or converts a name that is not known to
 * hold a primitive (`` `${o}` ``, `base + o`: an object's `toString` or
 * `valueOf` is author code that may answer differently each time).
 * `converted` is false for a value handed on as it is: `path.relative`
 * throws on an argument that is not a string, so a bare name there is one.
 */
function mayVary(node: TSESTree.Node, context: PathContainmentContext, at: TSESTree.Node, converted: boolean): boolean {
  const { sourceCode } = context;
  if (VARYING.has(node.type)) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    return isWrittenName(node, sourceCode, at) || (converted && !isPrimitiveValued(node, context));
  }
  const keys = sourceCode.visitorKeys[node.type] ?? [];
  return keys.some((key) => {
    const child = (node as unknown as Record<string, unknown>)[key];
    const children = Array.isArray(child) ? child : [child];
    return children.some(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as { type?: unknown }).type === 'string' &&
        mayVary(item as TSESTree.Node, context, at, isConvertedBy(node, item as TSESTree.Node, converted)),
    );
  });
}

/**
 * The whole expression a call is evaluated in: the outermost expression
 * around it inside its statement and function. Every refusal that pairs with
 * the call sits in it.
 */
function expressionRoot(call: TSESTree.Node): TSESTree.Node {
  let root = call;
  for (let parent = root.parent; parent != null; parent = root.parent) {
    if (
      isFunctionNode(parent) ||
      !(parent.type.endsWith('Expression') || parent.type === AST_NODE_TYPES.TSTypeAssertion)
    ) {
      break;
    }
    root = parent;
  }
  return root;
}

/**
 * The key of an inline `relative(base, resolved)` call: its base and target
 * tokens (string text kept as written), so only tests of the same call pair
 * up. A call that may differ from one run to the next (see `mayVary`) gets a
 * key of its own and pairs with nothing.
 */
function inlineKey(call: TSESTree.CallExpression, context: PathContainmentContext): RelativeKey {
  const parts = call.arguments.slice(0, 2);
  const at = expressionRoot(call);
  if (parts.some((part) => mayVary(part, context, at, false))) {
    return call;
  }
  const tokens = parts.map((part) =>
    context.sourceCode
      .getTokens(part)
      .map((token) => token.value)
      .join(' '),
  );
  return `relative(${JSON.stringify(tokens)})`;
}

/**
 * What a `relative(base, resolved)` result is read through: the inline call
 * (keyed by its base and target text) or the binding it is stored in. Null
 * for anything else.
 */
function relativeOf(raw: TSESTree.Node, context: PathContainmentContext): RelativeKey | null {
  const node = peel(raw);
  const isRelative = (candidate: TSESTree.Node): boolean => {
    const inner = peel(candidate);
    if (inner.type !== AST_NODE_TYPES.CallExpression || context.pathFunction(inner.callee) !== 'relative') {
      return false;
    }
    const [base, target] = inner.arguments;
    return (
      base !== undefined &&
      target !== undefined &&
      base.type !== AST_NODE_TYPES.SpreadElement &&
      target.type !== AST_NODE_TYPES.SpreadElement &&
      context.holdsResolved(target) &&
      // The base as it is when the call runs: a `let` written only later still holds its initializer.
      acceptsBase(base, context, expressionRoot(inner))
    );
  };
  if (isRelative(node) && node.type === AST_NODE_TYPES.CallExpression) {
    return inlineKey(node, context);
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const init = singleInitializer(node, context.sourceCode);
  return init !== null && isRelative(init)
    ? (ASTUtils.findVariable(context.sourceCode.getScope(node), node) ?? null)
    : null;
}

function isDots(node: TSESTree.Node): boolean {
  const inner = peel(node);
  return (
    (inner.type === AST_NODE_TYPES.Literal && inner.value === '..') ||
    (inner.type === AST_NODE_TYPES.TemplateLiteral &&
      inner.expressions.length === 0 &&
      inner.quasis[0]?.value.cooked === '..')
  );
}

/** `'..' + sep` or `` `..${sep}` ``. */
function isDotsSeparator(raw: TSESTree.Node, context: PathContainmentContext): boolean {
  const node = peel(raw);
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return isDots(node.left) && context.isPathSep(node.right);
  }
  return (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 1 &&
    node.quasis[0]?.value.cooked === '..' &&
    node.quasis[1]?.value.cooked === '' &&
    context.isPathSep(node.expressions[0] as TSESTree.Node)
  );
}

type ParentRefusal = 'all' | 'exact' | 'nested';
/** A binding that holds a relative result, an inline call's text, or a call that pairs with nothing else. */
type RelativeKey = Variable | string | TSESTree.CallExpression;
interface Refusal {
  readonly key: RelativeKey;
  readonly kind: ParentRefusal | 'absolute';
}

/**
 * A term that is true when the relative result climbs or is absolute
 * (`rel.startsWith('..')`, `rel === '..'`, `rel.startsWith('..' + sep)`,
 * `isAbsolute(rel)`), with the result it reads; or, with `inside`, a term
 * that is true only when it does not (`rel !== '..'`, `!isAbsolute(rel)`).
 */
function relativeRefusal(raw: TSESTree.Node, context: PathContainmentContext, inside: boolean): Refusal | null {
  const term = peel(raw);
  if (inside) {
    if (term.type === AST_NODE_TYPES.UnaryExpression && term.operator === '!') {
      return relativeRefusal(term.argument, context, false);
    }
    if (term.type === AST_NODE_TYPES.BinaryExpression && (term.operator === '!==' || term.operator === '!=')) {
      return comparedDots(term, context);
    }
    return null;
  }
  if (term.type === AST_NODE_TYPES.BinaryExpression && (term.operator === '===' || term.operator === '==')) {
    return comparedDots(term, context);
  }
  for (const method of ['startsWith', 'includes']) {
    const call = methodCall(term, method);
    if (call === null) {
      continue;
    }
    const kind: ParentRefusal | null = isDots(call.arg)
      ? 'all'
      : method === 'startsWith' && isDotsSeparator(call.arg, context)
        ? 'nested'
        : null;
    const key = kind === null ? null : relativeOf(call.receiver, context);
    return key === null || kind === null ? null : { key, kind };
  }
  if (term.type === AST_NODE_TYPES.CallExpression && context.pathFunction(term.callee) === 'isAbsolute') {
    const arg = term.arguments[0];
    const key = arg === undefined ? null : relativeOf(arg, context);
    return key === null ? null : { key, kind: 'absolute' };
  }
  return null;
}

function comparedDots(term: TSESTree.BinaryExpression, context: PathContainmentContext): Refusal | null {
  if (term.left.type === AST_NODE_TYPES.PrivateIdentifier) {
    return null;
  }
  const other = isDots(term.right) ? term.left : isDots(term.left) ? term.right : null;
  const key = other === null ? null : relativeOf(other, context);
  return key === null ? null : { key, kind: 'exact' };
}

/** True when some relative result is refused both when it climbs and when it is absolute. */
function refusesBoth(refusals: readonly (Refusal | null)[]): boolean {
  const found = refusals.filter((refusal): refusal is Refusal => refusal !== null);
  return found.some((absolute) => {
    if (absolute.kind !== 'absolute') {
      return false;
    }
    const kinds = new Set(found.filter((refusal) => refusal.key === absolute.key).map((refusal) => refusal.kind));
    return kinds.has('all') || (kinds.has('exact') && kinds.has('nested'));
  });
}

function flatten(node: TSESTree.Node, operator: '&&' | '||'): TSESTree.Node[] {
  const inner = peel(node);
  if (inner.type === AST_NODE_TYPES.LogicalExpression && inner.operator === operator) {
    return [...flatten(inner.left, operator), ...flatten(inner.right, operator)];
  }
  return [inner];
}

function negation(node: TSESTree.Node): TSESTree.Node | null {
  const inner = peel(node);
  return inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!' ? peel(inner.argument) : null;
}

/**
 * A test that is true whenever the resolved path is outside the base:
 * `!full.startsWith(base + sep)`, `!isInside(base, full)`, or
 * `rel.startsWith('..') || isAbsolute(rel)`.
 */
export function failsOutside(test: TSESTree.Node, context: PathContainmentContext): boolean {
  const terms = flatten(test, '||');
  return (
    terms.some((term) => {
      const inner = negation(term);
      return inner !== null && (isStartsWithBase(inner, context) || isGuard(inner, context));
    }) || refusesBoth(terms.map((term) => relativeRefusal(term, context, false)))
  );
}

/** A test that is true only when the resolved path is inside the base. */
export function holdsInside(test: TSESTree.Node, context: PathContainmentContext): boolean {
  const terms = flatten(test, '&&');
  return (
    terms.some((term) => isStartsWithBase(term, context) || isGuard(term, context)) ||
    refusesBoth(terms.map((term) => relativeRefusal(term, context, true)))
  );
}

/** The guard predicate for a walker: `negated` asks for a test true when the path is outside. */
export function containmentGuard(
  context: PathContainmentContext,
): (test: TSESTree.Node, negated: boolean) => boolean {
  return (test, negated) => (negated ? failsOutside(test, context) : holdsInside(test, context));
}

function exitsBlock(node: TSESTree.Statement): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
    case AST_NODE_TYPES.BreakStatement:
    case AST_NODE_TYPES.ContinueStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement: {
      const last = node.body.at(-1);
      return last !== undefined && exitsBlock(last);
    }
    default:
      return false;
  }
}

/** The function scope node around `node` (a function, or the program). */
function functionOf(node: TSESTree.Node): TSESTree.Node | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (isFunctionNode(current)) {
      return current;
    }
  }
  return null;
}

/**
 * A guard test read through `!` and a `const` boolean initialised in the same
 * function before `at` (`const ok = full.startsWith(base + sep); if (!ok) return`).
 */
function expandTest(
  raw: TSESTree.Node,
  negated: boolean,
  at: TSESTree.Node,
  sourceCode: SourceCode,
): { test: TSESTree.Node; negated: boolean } {
  let test = peel(raw);
  let flipped = negated;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (test.type === AST_NODE_TYPES.UnaryExpression && test.operator === '!') {
      test = peel(test.argument);
      flipped = !flipped;
      continue;
    }
    if (test.type !== AST_NODE_TYPES.Identifier) {
      break;
    }
    const variable = ASTUtils.findVariable(sourceCode.getScope(test), test);
    const def = variable?.defs[0];
    if (
      variable == null ||
      variable.defs.length !== 1 ||
      def?.type !== 'Variable' ||
      def.parent.kind !== 'const' ||
      def.node.init == null ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init.range[0] > at.range[0] ||
      functionOf(def.node) !== functionOf(at)
    ) {
      break;
    }
    test = peel(def.node.init);
  }
  return { test, negated: flipped };
}

/**
 * True for an `if` with no `else` that returns, throws, breaks or continues
 * when its test, read through `!` and `const` booleans, is one `isGuard`
 * accepts as true when the path is outside (`if (!full.startsWith(base + sep)) return`):
 * everything after it in its block runs only for a path inside.
 */
export function isExitGuard(
  statement: TSESTree.Node,
  isGuard: (test: TSESTree.Node, negated: boolean) => boolean,
  sourceCode: SourceCode,
): boolean {
  if (
    statement.type !== AST_NODE_TYPES.IfStatement ||
    statement.alternate !== null ||
    !exitsBlock(statement.consequent)
  ) {
    return false;
  }
  if (isGuard(statement.test, true)) {
    return true;
  }
  const expanded = expandTest(statement.test, true, statement, sourceCode);
  return expanded.test !== peel(statement.test) && isGuard(expanded.test, expanded.negated);
}

/**
 * True when a test `isGuard` accepts decides whether `sink` runs: an `if`
 * before it in an enclosing block that exits when the test holds (`negated`),
 * or an `if`, `?:`, `&&` or `||` around it that runs it only when the test
 * passed. Tests are read through `!` and `const` booleans. Only blocks of the
 * function that holds the sink count: a function can run before the checks
 * around its definition, and a test in another function runs who knows when.
 */
export function isGuardedByBranchBefore(
  sink: TSESTree.Node,
  isGuard: (test: TSESTree.Node, negated: boolean) => boolean,
  sourceCode: SourceCode,
): boolean {
  const passes = (test: TSESTree.Node, negated: boolean, at: TSESTree.Node): boolean => {
    if (isGuard(test, negated)) {
      return true;
    }
    const expanded = expandTest(test, negated, at, sourceCode);
    return expanded.test !== peel(test) && isGuard(expanded.test, expanded.negated);
  };
  let child: TSESTree.Node = sink;
  for (let parent = sink.parent; parent != null; child = parent, parent = parent.parent) {
    if (isFunctionNode(parent)) {
      return false;
    }
    if (
      parent.type === AST_NODE_TYPES.BlockStatement ||
      parent.type === AST_NODE_TYPES.Program ||
      parent.type === AST_NODE_TYPES.StaticBlock ||
      parent.type === AST_NODE_TYPES.SwitchCase
    ) {
      const body: readonly TSESTree.Node[] =
        parent.type === AST_NODE_TYPES.SwitchCase ? parent.consequent : parent.body;
      for (const statement of body.slice(0, Math.max(body.indexOf(child), 0))) {
        if (isExitGuard(statement, isGuard, sourceCode)) {
          return true;
        }
      }
    }
    if (parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) {
      if (child === parent.consequent && passes(parent.test, false, parent)) {
        return true;
      }
      if (child === parent.alternate && passes(parent.test, true, parent)) {
        return true;
      }
    }
    if (isGuardedByLogical(parent, child, passes)) {
      return true;
    }
  }
  return false;
}

function isGuardedByLogical(
  parent: TSESTree.Node,
  child: TSESTree.Node,
  passes: (test: TSESTree.Node, negated: boolean, at: TSESTree.Node) => boolean,
): boolean {
  return (
    parent.type === AST_NODE_TYPES.LogicalExpression &&
    child === parent.right &&
    ((parent.operator === '&&' && passes(parent.left, false, parent)) ||
      (parent.operator === '||' && passes(parent.left, true, parent)))
  );
}

/**
 * True when `sink` is the right side of an `&&` or `||` whose left side
 * decides it runs (`inside && read(full)`, `outside || read(full)`), for
 * rules that walk `if` and `?:` guards on their own.
 */
export function isGuardedByLogicalBefore(
  sink: TSESTree.Node,
  isGuard: (test: TSESTree.Node, negated: boolean) => boolean,
  sourceCode: SourceCode,
): boolean {
  const passes = (test: TSESTree.Node, negated: boolean, at: TSESTree.Node): boolean => {
    if (isGuard(test, negated)) {
      return true;
    }
    const expanded = expandTest(test, negated, at, sourceCode);
    return expanded.test !== peel(test) && isGuard(expanded.test, expanded.negated);
  };
  let child: TSESTree.Node = sink;
  for (let parent = sink.parent; parent != null; child = parent, parent = parent.parent) {
    if (isFunctionNode(parent)) {
      return false;
    }
    if (isGuardedByLogical(parent, child, passes)) {
      return true;
    }
  }
  return false;
}

/** A configured guard called as a statement before `sink` in an enclosing block (`assertInside(base, full)`). */
export function isAssertedBefore(sink: TSESTree.Node, context: PathContainmentContext): boolean {
  let child: TSESTree.Node = sink;
  for (let parent = sink.parent; parent != null; child = parent, parent = parent.parent) {
    if (isFunctionNode(parent)) {
      return false;
    }
    if (parent.type !== AST_NODE_TYPES.BlockStatement && parent.type !== AST_NODE_TYPES.Program) {
      continue;
    }
    const body: readonly TSESTree.Node[] = parent.body;
    for (const statement of body.slice(0, Math.max(body.indexOf(child), 0))) {
      if (statement.type === AST_NODE_TYPES.ExpressionStatement && isGuard(statement.expression, context)) {
        return true;
      }
    }
  }
  return false;
}

/** True when a containment test decides whether `sink` runs (see the top of this module). */
export function isContainedBefore(sink: TSESTree.Node, context: PathContainmentContext): boolean {
  return (
    isGuardedByBranchBefore(sink, containmentGuard(context), context.sourceCode) || isAssertedBefore(sink, context)
  );
}

/**
 * True when the result of `call` is kept in a `const` and a containment test
 * of that binding decides something (a later read of it runs only when the
 * test passed, or an `if` that exits when the result is outside the base
 * follows the declaration as a statement of the same block), and every use
 * of the result is a read the test guards, a read the test itself makes, or
 * text in the message of the error thrown for a path outside. A use before
 * the guard, in the branch that exits, or in another function fails it. This is how a path is checked against
 * symbolic links (`const real = fs.realpathSync(full); if (!real.startsWith(base + sep)) throw ...`):
 * such a `realpath` call is the check, not a use of the path. A result that
 * is not stored this way, or is never tested, gives false.
 */
export function isContainmentTestedResult(
  call: TSESTree.CallExpression,
  context: Omit<PathContainmentContext, 'holdsResolved'>,
): boolean {
  const { sourceCode } = context;
  // The call as its value is stored: through `await`, type wrappers and optional chains.
  let value: TSESTree.Node = call;
  for (
    let parent: TSESTree.Node | undefined = value.parent;
    parent != null && parent !== peelOnce(parent);
    parent = value.parent
  ) {
    value = parent;
  }
  const declarator = value.parent;
  if (
    declarator?.type !== AST_NODE_TYPES.VariableDeclarator ||
    declarator.init !== value ||
    declarator.id.type !== AST_NODE_TYPES.Identifier ||
    declarator.parent.kind !== 'const'
  ) {
    return false;
  }
  const variable = sourceCode.getDeclaredVariables(declarator)[0];
  if (variable === undefined) {
    return false;
  }
  const tested: PathContainmentContext = {
    ...context,
    holdsResolved: (node) => {
      const inner = peel(node);
      return (
        inner.type === AST_NODE_TYPES.Identifier &&
        ASTUtils.findVariable(sourceCode.getScope(inner), inner) === variable
      );
    },
  };
  const reads = variable.references.filter((reference) => reference.isRead()).map((reference) => reference.identifier);
  // A read in another function runs who knows when: a hoisted function may be called before the guard.
  if (variable.references.some((reference) => reference.from.variableScope !== variable.scope.variableScope)) {
    return false;
  }
  // Something has to decide: an `if` that exits when the result is outside, as a later statement
  // of the block that holds the declaration, or a read that runs only when the test passed.
  const declaration = declarator.parent;
  const list = declaration.parent;
  const guard = containmentGuard(tested);
  const exits =
    isStatementList(list) &&
    (list.body as readonly TSESTree.Node[])
      .slice((list.body as readonly TSESTree.Node[]).indexOf(declaration) + 1)
      .some((statement) => isExitGuard(statement, guard, sourceCode));
  const guarded = (read: TSESTree.Node): boolean => isContainedBefore(read, tested);
  if (!exits && !reads.some(guarded)) {
    return false;
  }
  // And every use of the result is one of: a read the test guards, a read the test itself makes,
  // or text in the message of the error thrown for a path outside.
  return reads.every((read) => guarded(read) || isTestRead(read, context) || isThrownMessagePart(read));
}

/** True when `node` sits in the test of an `if` or `?:`, or on the left of `&&` / `||` / `??`. */
function isInTest(node: TSESTree.Node): boolean {
  let child = node;
  for (let parent = child.parent; parent != null && !isFunctionNode(parent); child = parent, parent = parent.parent) {
    if (
      ((parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) &&
        parent.test === child) ||
      (parent.type === AST_NODE_TYPES.LogicalExpression && parent.left === child)
    ) {
      return true;
    }
    if (parent.type.endsWith('Statement') || parent.type.endsWith('Declaration')) {
      return false;
    }
  }
  return false;
}

/**
 * True for a read a containment test makes of the result: its receiver in a
 * test (`real.startsWith(...)`), or an argument of `path.relative` /
 * `path.isAbsolute` whose call sits in a test or is kept in a `const`
 * (`const rel = path.relative(base, real)`), or an argument of a configured
 * guard call.
 */
function isTestRead(read: TSESTree.Node, context: Omit<PathContainmentContext, 'holdsResolved'>): boolean {
  const parent = read.parent;
  if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === read) {
    return isInTest(parent);
  }
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.callee === read) {
    return false;
  }
  // A configured guard that takes the result is the test.
  if (context.isGuardCall?.(parent) === true) {
    return true;
  }
  const fn = context.pathFunction(parent.callee);
  if (fn !== 'relative' && fn !== 'isAbsolute') {
    return false;
  }
  const holder = parent.parent;
  return (
    isInTest(parent) ||
    (holder.type === AST_NODE_TYPES.VariableDeclarator && holder.init === parent && holder.parent.kind === 'const')
  );
}

/**
 * True when `node` is only text in the message of an error that is thrown
 * right there: interpolated or concatenated into an argument of
 * `throw new Error(...)` (any constructor whose name ends in `Error`).
 */
function isThrownMessagePart(node: TSESTree.Node): boolean {
  let value = node;
  for (let parent = value.parent; parent != null; value = parent, parent = parent.parent) {
    if (
      parent.type === AST_NODE_TYPES.TemplateLiteral ||
      (parent.type === AST_NODE_TYPES.BinaryExpression && parent.operator === '+')
    ) {
      continue;
    }
    return (
      (parent.type === AST_NODE_TYPES.NewExpression || parent.type === AST_NODE_TYPES.CallExpression) &&
      parent.callee !== value &&
      parent.callee.type === AST_NODE_TYPES.Identifier &&
      parent.callee.name.endsWith('Error') &&
      parent.parent.type === AST_NODE_TYPES.ThrowStatement
    );
  }
  return false;
}

/**
 * True when the file may change `process.env`: it writes, updates or deletes
 * a member of `process.env` or of `process`, or uses either one in any way
 * but reading a member under a fixed key (`Object.assign(process.env, o)`,
 * `populate(process.env, parsed)`, `const env = process.env`).
 */
function writesProcessEnv(sourceCode: SourceCode): boolean {
  const cached = ENV_WRITES.get(sourceCode.ast);
  if (cached !== undefined) {
    return cached;
  }
  const globalScope = sourceCode.scopeManager?.globalScope ?? null;
  const references =
    globalScope === null
      ? []
      : [
          ...globalScope.through,
          ...globalScope.variables.filter((variable) => variable.defs.length === 0).flatMap((variable) => variable.references),
        ].filter((reference) => reference.identifier.name === 'process');
  /** True when a use of `process` (or of `process.env`, with `env`) is more than a read of a fixed member. */
  const changes = (object: TSESTree.Node, env: boolean): boolean => {
    let value = object;
    for (
      let parent: TSESTree.Node | undefined = value.parent;
      parent != null && parent.type !== AST_NODE_TYPES.AwaitExpression && peelOnce(parent) === value;
      parent = value.parent
    ) {
      value = parent;
    }
    const member = value.parent;
    if (member?.type !== AST_NODE_TYPES.MemberExpression || member.object !== value) {
      // `typeof process` reads nothing; any other use hands it on.
      return !(member?.type === AST_NODE_TYPES.UnaryExpression && member.operator === 'typeof');
    }
    if (isWriteTarget(member)) {
      return true;
    }
    const key = memberName(member);
    if (key === null) {
      return env ? false : true;
    }
    return !env && key === 'env' ? changes(member, true) : false;
  };
  const result = references.some((reference) => changes(reference.identifier, false));
  ENV_WRITES.set(sourceCode.ast, result);
  return result;
}

const ENV_WRITES = new WeakMap<TSESTree.Program, boolean>();

/** `require('<name>')` destructured at the top of the file: `const { ROOT } = require('./config')`. */
function isRequiredBinding(variable: Variable, sourceCode: SourceCode): boolean {
  const def = variable.defs[0];
  return (
    def?.type === 'Variable' &&
    def.parent.kind === 'const' &&
    def.parent.parent.type === AST_NODE_TYPES.Program &&
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    def.node.init != null &&
    requiredModule(def.node.init, sourceCode) !== null &&
    def.node.id.properties.some(
      (property) => property.type === AST_NODE_TYPES.Property && property.value === def.name && !property.computed,
    )
  );
}

/** The key a property of an object literal is written under, or null when it is computed, a method or an accessor. */
function plainPropertyKey(property: TSESTree.ObjectLiteralElement): string | null {
  if (property.type !== AST_NODE_TYPES.Property || property.computed || property.method || property.kind !== 'init') {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
}

/**
 * The value a `const` object or array literal holds under `key`, when nothing
 * can have changed it: the binding is a plain `const`, every other reference
 * to it is a read of a member under a fixed key that is not written, called,
 * updated or deleted (so the holder is never handed on, spread, or mutated
 * through a method), it is not exported, and the literal writes the key
 * exactly once, with no spread, computed key, method or accessor in it. Null
 * for anything else.
 */
function holderEntry(holder: TSESTree.Identifier, key: string, sourceCode: SourceCode): TSESTree.Node | null {
  const variable = ASTUtils.findVariable(sourceCode.getScope(holder), holder);
  const def = variable?.defs[0];
  if (
    variable == null ||
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init == null ||
    // An exported holder can be written by any module that imports it.
    def.parent.parent.type === AST_NODE_TYPES.ExportNamedDeclaration
  ) {
    return null;
  }
  const onlyRead = variable.references.every((reference) => {
    if (reference.init === true) {
      return true;
    }
    const member = reference.identifier.parent;
    return (
      member.type === AST_NODE_TYPES.MemberExpression &&
      member.object === reference.identifier &&
      memberName(member) !== null &&
      !isWriteTarget(member) &&
      !(member.parent.type === AST_NODE_TYPES.CallExpression && member.parent.callee === member) &&
      !(member.parent.type === AST_NODE_TYPES.MemberExpression && member.parent.object === member)
    );
  });
  if (!onlyRead) {
    return null;
  }
  const literal = def.node.init;
  if (literal.type === AST_NODE_TYPES.ObjectExpression) {
    if (literal.properties.some((property) => plainPropertyKey(property) === null)) {
      return null;
    }
    const written = literal.properties.filter((property) => plainPropertyKey(property) === key);
    const [only] = written;
    return written.length === 1 && only?.type === AST_NODE_TYPES.Property ? only.value : null;
  }
  if (literal.type === AST_NODE_TYPES.ArrayExpression && /^(?:0|[1-9]\d*)$/u.test(key)) {
    if (literal.elements.some((element) => element === null || element.type === AST_NODE_TYPES.SpreadElement)) {
      return null;
    }
    return literal.elements[Number(key)] ?? null;
  }
  return null;
}

/**
 * True when the value of `raw` is fixed text the author wrote, read through
 * its bindings, so nothing an untrusted source produced can be in it. Fixed
 * is an allow-list:
 *
 *  - a literal that is not a regex, and a template, a `+`, a `?:`, `||`,
 *    `&&` or `??` of fixed parts;
 *  - `process.cwd()`, `__dirname`, `__filename`,
 *    `import.meta.dirname` / `filename` / `url`, `path.sep`, and
 *    `process.env.NAME` in a file that never changes the environment (see
 *    `writesProcessEnv`);
 *  - a binding another module exports, read as it is: a default or named
 *    import, or a name destructured from the global `require` in a `const`
 *    at the top of the file. What that module puts in it is not read;
 *  - `String(x)` and a function known to return a string whose callee is
 *    bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`,
 *    Electron's `app.getPath`: see `isPrimitiveValued`), with fixed arguments;
 *  - a name whose one declaration is a plain `const` name (not a pattern)
 *    with a fixed initializer. Such a value is a string, so no later use of
 *    the name can change it;
 *  - a member under a fixed key of a `const` object or array literal that
 *    is only ever read by member (see `holderEntry`), when the literal
 *    writes that key once with a fixed value.
 *
 * Everything else is not fixed: a call of a local function, a class member,
 * `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a
 * `let`, any other destructured binding (its default may be anything), a
 * holder that is written, exported, handed to a call or spread, and any part
 * `isUntrusted` flags.
 */
export function isFixedValue(
  raw: TSESTree.Node,
  sourceCode: SourceCode,
  isUntrusted: (node: TSESTree.Node) => boolean,
  seen: Set<Variable> = new Set(),
  depth = 0,
): boolean {
  if (depth > MAX_DEPTH || isUntrusted(raw)) {
    return false;
  }
  const fixed = (node: TSESTree.Node): boolean => isFixedValue(node, sourceCode, isUntrusted, seen, depth + 1);
  // Type wrappers and optional chains only: an awaited value may be anything.
  let node = raw;
  while (node.type !== AST_NODE_TYPES.AwaitExpression && peelOnce(node) !== node) {
    node = peelOnce(node);
  }
  if (node !== raw && isUntrusted(node)) {
    return false;
  }
  switch (node.type) {
    case AST_NODE_TYPES.Literal:
      return !('regex' in node);
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.every(fixed);
    case AST_NODE_TYPES.BinaryExpression:
      return node.operator === '+' && fixed(node.left) && fixed(node.right);
    case AST_NODE_TYPES.LogicalExpression:
      return fixed(node.left) && fixed(node.right);
    case AST_NODE_TYPES.ConditionalExpression:
      return fixed(node.consequent) && fixed(node.alternate);
    case AST_NODE_TYPES.CallExpression: {
      if (isProcessCwd(node, sourceCode)) {
        return true;
      }
      const bound = moduleExport(node.callee, sourceCode);
      const known =
        isGlobalName(peel(node.callee), 'String', sourceCode) ||
        (bound !== null && STRING_FUNCTIONS.get(bound.module)?.has(bound.path) === true);
      return known && node.arguments.every((arg) => arg.type !== AST_NODE_TYPES.SpreadElement && fixed(arg));
    }
    case AST_NODE_TYPES.MemberExpression: {
      if (isProcessEnvMember(node, sourceCode)) {
        // A fixed name, in a file that never changes the environment.
        return memberName(node) !== null && !writesProcessEnv(sourceCode);
      }
      if (node.object.type === AST_NODE_TYPES.MetaProperty && META_STRINGS.has(memberName(node) ?? '')) {
        return true;
      }
      const bound = moduleExport(node, sourceCode);
      if (bound?.module === 'path' && (bound.path === 'sep' || bound.path === 'delimiter')) {
        return true;
      }
      const key = memberName(node);
      const holder = peel(node.object);
      const entry =
        key !== null && holder.type === AST_NODE_TYPES.Identifier ? holderEntry(holder, key, sourceCode) : null;
      return entry !== null && fixed(entry);
    }
    case AST_NODE_TYPES.Identifier: {
      const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
      if (variable === null || variable.defs.length === 0) {
        return MODULE_STRINGS.has(node.name);
      }
      const def = variable.defs[0];
      if (variable.defs.length !== 1 || def === undefined) {
        return false;
      }
      // A binding another module exports, read as it is: what that module puts in it is out of scope.
      if (
        (def.type === 'ImportBinding' && def.node.type !== AST_NODE_TYPES.ImportNamespaceSpecifier) ||
        isRequiredBinding(variable, sourceCode)
      ) {
        return true;
      }
      if (
        def.type !== 'Variable' ||
        def.parent.kind !== 'const' ||
        def.node.id.type !== AST_NODE_TYPES.Identifier ||
        def.node.init == null ||
        seen.has(variable)
      ) {
        return false;
      }
      // `seen` holds the names being read right now: a name that leads back to itself is not fixed.
      seen.add(variable);
      try {
        return fixed(def.node.init);
      } finally {
        seen.delete(variable);
      }
    }
    default:
      return false;
  }
}
