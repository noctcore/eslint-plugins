import {
  AST_NODE_TYPES,
  containmentGuard,
  enclosingFunction,
  failsOutside,
  findVariable,
  holdsInside,
  isAssertedBefore,
  isExitGuard,
  isGuardedByLogicalBefore,
  isProcessCwd,
  singleInitializer,
  walkSome,
  type PathContainmentContext,
  type TSESLint,
  type TSESTree,
} from '@noctcore/eslint-utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import {
  actsOnDirectory,
  collectPathBindings,
  fsFunction,
  fsPathArguments,
  isPathSep,
  pathFunction,
  peel,
  positionalArguments,
  propertyName,
  type ArgumentPositions,
  type PathBindings,
} from '../fs-sinks';
import { isAllowlistedMember, isGuardedBefore, isProvenSafeValue } from '../guards';
import { isRequestFieldParameter, requestSourceOf, type TaintOptions } from '../request-taint';
import { readShadowedByWith, readsShadowedByWith, shadowingWiths } from '../utils';
import {
  ELEMENT_CALLBACKS,
  flowStep,
  flowSteps,
  handlerRole,
  isImmediateCallback,
  stringPieces,
  type FlowStep,
} from '../value-flow';

const RULE_NAME = 'require-path-containment';

export interface RequirePathContainmentOptions {
  readonly requestObjects?: readonly string[];
  readonly containmentGuards?: readonly string[];
  /** Callees (source text) whose result is a safe file name. */
  readonly sanitizers?: readonly string[];
}

type RuleOptions = [RequirePathContainmentOptions];
type MessageIds = 'unguardedPathJoin' | 'unguardedFsPath' | 'unguardedFsHelper';
type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type FunctionNode =
  | TSESTree.FunctionDeclaration
  | TSESTree.FunctionExpression
  | TSESTree.ArrowFunctionExpression;

/*
 * Path-traversal precision, OPT-IN. `path.join(baseDir, req.params.file)` lets a
 * crafted `../../etc/passwd` escape the intended directory. The safe pattern is
 * to resolve, then verify the result still starts with the base dir and a
 * separator before touching the filesystem.
 *
 * JOIN CHECK. It fires when a member expression rooted at a request-shaped
 * object (`req.*` / `request.*` by default, configurable) is passed directly
 * into `join` / `resolve` from `path` / `node:path`, and the joined value is
 * never tested. Directly means the requester's text as it came in: the
 * member, an exact move of it (`../value-flow`), a binding destructured from
 * a request value (`const { name } = req.params`), a member of a binding that
 * holds one (`const q = req.query; q.name`) and a member of a spread copy
 * (`const copy = { ...req.params }; copy.name`). A test takes the joined value (the variable it is stored in,
 * and any variable initialised from that one through `normalize`, a one
 * argument `resolve` or `join`, or `realpath`), with the matcher shared with
 * the electron rule (`@noctcore/eslint-utils` `pathContainment`):
 * `full.startsWith(base + sep)` (the base must end in a separator, or
 * `/srv/app-evil` passes a test for `/srv/app`), a `path.relative(base, full)`
 * result refused when it climbs and when it is absolute (on Windows `relative`
 * returns an absolute path across drives), or a configured guard function
 * `isInside(base, full)`, against a base the input does not pick and that is
 * not `/`, `''`, `path.sep`, `process.cwd()` or built only from such parts. The test counts only when its
 * result decides whether a later use of the joined value runs (an `if` that
 * exits when the path is outside decides that for all that follows); an ignored test,
 * one that guards another statement, and one in a nested function do not. A
 * test of some other string (`name.startsWith('.')`) is not. An escape-hatch
 * comment containing `path-containment` anywhere in the function silences it.
 *
 * FILESYSTEM SINKS. The path argument of an `fs` call (`readFileSync`,
 * `writeFile`, `rm`, `existsSync`, `watch`, `createReadStream`, ...) through
 * `fs`, `fs.promises`, `fs/promises`, named imports, `require` and dynamic
 * `import()` (see `../fs-sinks`), or of Express's `res.sendFile` /
 * `res.download`, is followed back through in-function data flow
 * (`../request-taint`). It is reported when request-shaped input reaches it,
 * unless:
 *  - the flow is cut by an allowlist, an anchored regex or a schema that
 *    admits no `/`, `\`, `:` and cannot match `.`, `..` or an empty value
 *    (`../guards`), a number conversion, `path.extname`, or a configured
 *    sanitizer;
 *  - it passes through `path.basename` into a binding that is refused as `.`
 *    and `..` before the sink (`basename('..')` is `'..'`, so a bare
 *    `basename` is not containment), and as `''` too before a call that acts
 *    on a directory (`rm`, `readdir`, fs-extra `remove`: `join(base, '')` is
 *    the base);
 *  - the path is resolved and one of the tests above runs before the sink on
 *    every path to it (an `if` that exits, or an `if`, `?:`, `&&` or `||`
 *    around the sink). A test that only runs somewhere in the function does
 *    not count here. The tested path must reach the sink as it is (through
 *    bindings, a literal holder or an identity helper): `join(full, '..')`,
 *    `full + '/..'` and the like are new paths.
 * A join argument read through destructuring, a spread copy or a binding
 * that holds a request object is reported at the join and at the fs sink the
 * joined value reaches (once, at the sink, when the join is written inside
 * the sink call); a direct one only at the join. A callback's element
 * parameter is followed back to the array the callback is handed to
 * (`names.forEach((n) => ...)`, `map`, `filter`, `reduce`, `sort`, and the
 * value of `promise.then((v) => ...)`): an element of an array literal
 * written in place is that element as it is, an element of anything else
 * carries what that value carries, like the binding of `for...of`.
 * `res.sendFile(p, { root })` is checked on the root: Express refuses a `..`
 * segment of `p` (after decoding it) and serves it under the root. A root that
 * confines nothing (`'/'`, `''`, `'.'`, `process.cwd()`, `path.join()`, a
 * template or a `+` of such parts, an environment
 * value that may be unset) is not one, so `p` is checked instead; a spread or
 * a later `root` key after the root may replace it. After a spread of unknown
 * length, every later argument of an fs call is checked as a path.
 *
 * HELPERS. A call to a local function (a declaration, or a `const` or a `let`
 * never reassigned that holds one) that forwards one of its parameters to an
 * fs sink path with no containment check is reported at the call when request
 * input reaches that argument. A destructured parameter is followed by key.
 * The function is also found under another name (`const r = read`), written
 * in place and called, through `call`, `apply` and `bind`, passed by name to
 * an array method or to `then`, as a function property of an object literal
 * held in a `const`, as a static method, and as a method of the class around
 * the call (`this.read`). A helper that hands its parameter on to another
 * local function is followed as well; functions that call each other are
 * read again until nothing new is found.
 *
 * NOT MODELLED. Symbolic links (a contained path can still point outside;
 * compare `fs.realpath` results for that), `path.posix` / `path.win32` (never
 * read as containment), Windows names with a trailing dot or space (`.. `
 * passes a `..` check and Win32 trims it), methods of other objects, helpers
 * that take the callback they run, and anything in another module.
 */
const DEFAULT_REQUEST_OBJECTS: readonly string[] = ['req', 'request'];
const HATCH_TOKEN = 'path-containment';
const BUILDERS: ReadonlySet<string> = new Set(['join', 'resolve']);
const REALPATH: ReadonlySet<string> = new Set(['realpath', 'realpathSync']);
const MAX_DEPTH = 8;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    requestObjects: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Root object names treated as request-shaped input, e.g. `ctx` or a renderer-writable `settings` object.',
    },
    containmentGuards: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Names of project helpers that verify containment; a call to one that takes the resolved path counts as a guard.',
    },
    sanitizers: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Callees (source text, such as `toSafeName`) whose result is a safe file name (never `.` or `..`, no separator), so request input passed through one does not reach an fs path.',
    },
  },
};

/**
 * True for a root text that confines nothing: every segment is empty or `.`,
 * so it normalises to `''`, `/` or the working directory (`'.//'`, `'/.'`).
 */
function isWeakRootText(text: string): boolean {
  return text.split(/[\\/]/u).every((segment) => segment === '' || segment === '.');
}

/** An fs sink a helper's parameter reaches. */
interface HelperSink {
  readonly method: string;
  /** For a destructured parameter, the top-level keys whose bindings reach it; null for the whole value. */
  readonly keys: ReadonlySet<string> | null;
}

/** The top-level key of an object pattern that holds `name` (`a` for `{ a: { b } }`), else null. */
function topLevelKey(pattern: TSESTree.Node, name: TSESTree.Identifier): string | null {
  if (pattern.type !== AST_NODE_TYPES.ObjectPattern) {
    return null;
  }
  for (const property of pattern.properties) {
    if (property.range[0] > name.range[0] || property.range[1] < name.range[1]) {
      continue;
    }
    if (property.type !== AST_NODE_TYPES.Property) {
      return null;
    }
    if (property.key.type === AST_NODE_TYPES.Identifier && !property.computed) {
      return property.key.name;
    }
    return property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
  }
  return null;
}

/** The root identifier of a member chain (`req.params.file` gives `req`), through type wrappers. */
function rootIdentifier(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = peel(node);
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    current = peel(current.object);
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

/** True when `root` names a request object: by name, or by its place in a handler. */
function isRequestRoot(
  root: TSESTree.Identifier,
  requestObjects: ReadonlySet<string>,
  sourceCode: SourceCode,
): boolean {
  return requestObjects.has(root.name) || handlerRole(root, sourceCode) === 'request';
}

/** How many bindings a join argument is read back through after the exact moves end. */
const MAX_LOOSE_DEPTH = 4;

/** A request value that reaches a join, and how it was read. */
interface JoinSource {
  readonly node: TSESTree.Node;
  /**
   * True when it was read through a move the exact walk does not make: a
   * destructured binding, a spread copy, a member of a binding that holds a
   * request object.
   */
  readonly loose: boolean;
}

/**
 * The request value an expression is, read through exact moves (type
 * wrappers, optional chains, `const name = req.params.name`, a helper that
 * returns its argument, a callback's value): the member, `'safe'` when a
 * value on the way is proven safe for a path or checked against a literal
 * allowlist, else null. With `bare`, a request object itself counts too
 * (`req` in `const { params } = req`).
 */
function directSource(
  steps: readonly FlowStep[],
  requestObjects: ReadonlySet<string>,
  sourceCode: SourceCode,
  bare: boolean,
): TSESTree.Node | 'safe' | null {
  for (const step of steps) {
    const inner = peel(step.node);
    if (inner.type === AST_NODE_TYPES.Identifier) {
      if (isProvenSafeValue(inner, step.sink, 'path', sourceCode)) {
        return 'safe';
      }
      if (bare && isRequestRoot(inner, requestObjects, sourceCode)) {
        return step.node;
      }
      // A name a request `with` object may stand in for is that object's member.
      const variable = findVariable(sourceCode.getScope(inner), inner);
      for (const statement of shadowingWiths(inner, variable)) {
        const root = rootIdentifier(statement.object);
        if (root !== null && isRequestRoot(root, requestObjects, sourceCode)) {
          return statement.object;
        }
      }
      continue;
    }
    if (inner.type !== AST_NODE_TYPES.MemberExpression) {
      continue;
    }
    const root = rootIdentifier(inner);
    if (root !== null && isRequestRoot(root, requestObjects, sourceCode)) {
      return isAllowlistedMember(step.node, step.sink, sourceCode) ? 'safe' : step.node;
    }
  }
  return null;
}

/** The pattern assignment that writes `identifier` (`({ name } = req.params)`), else null. */
function patternAssignment(identifier: TSESTree.Node): TSESTree.AssignmentExpression | null {
  let child = identifier;
  for (let parent = child.parent; parent != null; child = parent, parent = parent.parent) {
    switch (parent.type) {
      case AST_NODE_TYPES.Property:
        if (parent.value !== child) {
          return null;
        }
        break;
      case AST_NODE_TYPES.ObjectPattern:
      case AST_NODE_TYPES.ArrayPattern:
      case AST_NODE_TYPES.RestElement:
        break;
      case AST_NODE_TYPES.AssignmentPattern:
        if (parent.left !== child) {
          return null;
        }
        break;
      case AST_NODE_TYPES.AssignmentExpression:
        return parent.left === child && child !== identifier && parent.operator === '=' ? parent : null;
      default:
        return null;
    }
  }
  return null;
}

/**
 * The one value a binding is filled from: the initializer of a declaration
 * that is never written again (a plain name or a pattern), or the right side
 * of the one pattern assignment that writes a binding declared without a
 * value. Null when the binding has another writer or more than one
 * declaration.
 */
function filledFrom(variable: Variable): TSESTree.Expression | null {
  let filled = FILLED_FROM.get(variable);
  if (filled === undefined) {
    filled = readFilledFrom(variable);
    FILLED_FROM.set(variable, filled);
  }
  return filled;
}

/**
 * `filledFrom` per binding. It reads every reference of the binding, and a module-level binding
 * read by every handler is asked again for each read, so without this a file costs the square of
 * its reads. A binding's definitions and references are fixed once the file is analyzed.
 */
const FILLED_FROM = new WeakMap<Variable, TSESTree.Expression | null>();

function readFilledFrom(variable: Variable): TSESTree.Expression | null {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def?.type !== 'Variable') {
    return null;
  }
  const writes = variable.references.filter((reference) => reference.isWrite() && reference.init !== true);
  if (def.node.init != null) {
    return writes.length === 0 ? def.node.init : null;
  }
  const [write] = writes;
  if (writes.length !== 1 || write === undefined) {
    return null;
  }
  return patternAssignment(write.identifier)?.right ?? null;
}

/**
 * The request value at the end of an exact walk that stopped on a local
 * binding or on a member of one: a binding destructured from a request value
 * (`const { name } = req.params`, `const { params: { name } } = req`,
 * `({ name } = req.query)`), a member of a binding that holds one
 * (`const q = req.query; q.name`) and a member of a spread copy
 * (`const copy = { ...req.params }; copy.name`). These are still the
 * requester's text as it came in. Anything the walk cannot read (a second
 * writer, a call, more than {@link MAX_LOOSE_DEPTH} bindings) gives null,
 * which leaves the value to the fs sink check.
 */
function looseSource(
  last: FlowStep,
  requestObjects: ReadonlySet<string>,
  sourceCode: SourceCode,
  depth = 0,
): TSESTree.Node | 'safe' | null {
  if (depth > MAX_LOOSE_DEPTH) {
    return null;
  }
  const inner = peel(last.node);
  const member = inner.type === AST_NODE_TYPES.MemberExpression;
  const root = member ? rootIdentifier(inner) : inner.type === AST_NODE_TYPES.Identifier ? inner : null;
  if (root === null) {
    return null;
  }
  if (
    member &&
    (isAllowlistedMember(last.node, last.sink, sourceCode) || isProvenSafeValue(inner, last.sink, 'path', sourceCode))
  ) {
    return 'safe';
  }
  const variable = findVariable(sourceCode.getScope(root), root);
  const filled = variable == null ? null : filledFrom(variable);
  if (filled === null) {
    return null;
  }
  // A key the exact walk could not read off an object or array literal comes from one of its spreads.
  const holder = peel(filled);
  const spreads = (entries: readonly (TSESTree.Node | null)[]): TSESTree.Node[] =>
    entries.flatMap((entry) => (entry?.type === AST_NODE_TYPES.SpreadElement ? [entry.argument] : []));
  const candidates =
    holder.type === AST_NODE_TYPES.ObjectExpression
      ? spreads(holder.properties)
      : holder.type === AST_NODE_TYPES.ArrayExpression
        ? spreads(holder.elements)
        : [filled];
  for (const candidate of candidates) {
    const steps = flowSteps(candidate, last.sink, sourceCode, 'taint');
    const found =
      directSource(steps, requestObjects, sourceCode, true) ??
      looseSource(steps.at(-1) as FlowStep, requestObjects, sourceCode, depth + 1);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * The first request value an argument of a join is: read through exact moves
 * (see `directSource`), and past their end through destructuring, spread
 * copies and members of a binding that holds a request value (see
 * `looseSource`). A value proven safe for a path on the way stops the search
 * for that argument.
 */
function requestSource(
  call: TSESTree.CallExpression,
  requestObjects: ReadonlySet<string>,
  sourceCode: SourceCode,
): JoinSource | null {
  for (const arg of call.arguments) {
    const steps = flowSteps(arg, call, sourceCode, 'taint');
    const direct = directSource(steps, requestObjects, sourceCode, false);
    if (direct === 'safe') {
      continue;
    }
    if (direct !== null) {
      return { node: direct, loose: false };
    }
    const loose = looseSource(steps.at(-1) as FlowStep, requestObjects, sourceCode);
    if (loose !== null && loose !== 'safe') {
      return { node: loose, loose: true };
    }
  }
  return null;
}

export const requirePathContainmentRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Request-shaped input (`req.*`) reaching `path.join` / `path.resolve` or the path of an `fs` call (or `res.sendFile`) without a containment test is a path-traversal sink.',
      cwe: ['CWE-22'],
      owasp: ['A01:2021'],
      securitySeverity: 7.5,
    },
    schema: [optionSchema],
    messages: {
      unguardedFsPath:
        '`{{source}}` (request-shaped input) reaches the path of `{{method}}(...)` with no containment check, a path-traversal sink. Check the value against an allowlist or an anchored regex that cannot match `.` or `..` (`/^[\\w-][\\w.-]*$/`), refuse `.` and `..` after `path.basename(...)` (and an empty name before a call that acts on a directory), or resolve the path and verify it stays under the base dir (`resolved.startsWith(baseDir + sep)`) before the call. If this path is already safe, add a `// path-containment: <reason>` comment.',
      unguardedFsHelper:
        '`{{source}}` (request-shaped input) is passed to `{{helper}}(...)`, which uses it as the path of `{{method}}(...)` with no containment check, a path-traversal sink. Check the value before the call (an allowlist, or an anchored regex that cannot match `.` or `..`), or resolve the path in the helper and verify it stays under the base dir. If this path is already safe, add a `// path-containment: <reason>` comment.',
      unguardedPathJoin:
        '`{{source}}` (request-shaped input) flows into `{{method}}(...)` and the result is never tested for containment, a path-traversal sink. Store the result and verify it stays under the base dir (`resolved.startsWith(baseDir + sep)`). If this path is already safe, add a `// path-containment: <reason>` comment.',
    },
  },
  defaultOptions: [{ requestObjects: DEFAULT_REQUEST_OBJECTS, containmentGuards: [], sanitizers: [] }],
  create(context, [options]) {
    const requestObjects = new Set(options.requestObjects ?? DEFAULT_REQUEST_OBJECTS);
    const guards = new Set(options.containmentGuards ?? []);
    const { sourceCode } = context;
    let bindings: PathBindings | null = null;
    let taintOptions: TaintOptions | null = null;
    const helperCache = new Map<FunctionNode, Map<number, HelperSink>>();
    /** Functions whose entry in `helperCache` is final. */
    const settledHelpers = new Set<FunctionNode>();
    /** The pass of `helperSinks` that is running: the functions it has read, and whether one found more than before. */
    interface HelperPass {
      readonly seen: Set<FunctionNode>;
      changed: boolean;
    }
    let helperPass: HelperPass | null = null;

    // A callback run where it is passed (`[x].forEach((v) => ...)`) is part of the function around it.
    const scopeOf = (node: TSESTree.Node): TSESTree.Node => {
      let fn = enclosingFunction(node);
      while (fn !== null && isImmediateCallback(fn, sourceCode)) {
        fn = enclosingFunction(fn);
      }
      return fn ?? sourceCode.ast;
    };
    // A handler's response parameter under another name: `(a, b) => b.sendFile(p)`.
    const isResponse = (node: TSESTree.Identifier): boolean => handlerRole(node, sourceCode) === 'response';

    const hatched = (node: TSESTree.Node): boolean => {
      const scope = scopeOf(node);
      return sourceCode
        .getAllComments()
        .some(
          (comment) =>
            comment.range[0] >= scope.range[0] &&
            comment.range[1] <= scope.range[1] &&
            comment.value.includes(HATCH_TOKEN),
        );
    };

    // -----------------------------------------------------------------------
    // The resolved path and the values that hold it
    // -----------------------------------------------------------------------

    /**
     * For a call that keeps one path value (`normalize(p)`, `resolve(p)`,
     * `join(p)`, `realpath(p)`), that value; for a `join` / `resolve` of
     * several segments, the call itself as a root; else null.
     */
    const pathStep = (
      node: TSESTree.Node,
      current: PathBindings,
    ): { kind: 'wrap'; arg: TSESTree.Node } | { kind: 'builder' } | null => {
      if (node.type !== AST_NODE_TYPES.CallExpression) {
        return null;
      }
      const first = node.arguments[0];
      if (first === undefined || first.type === AST_NODE_TYPES.SpreadElement) {
        return null;
      }
      const name = pathFunction(node.callee, current);
      if (name !== null && BUILDERS.has(name)) {
        return node.arguments.length === 1 ? { kind: 'wrap', arg: first } : { kind: 'builder' };
      }
      if (name === 'normalize' || REALPATH.has(fsFunction(node.callee, current) ?? '')) {
        return { kind: 'wrap', arg: first };
      }
      return null;
    };

    /**
     * The call a sink's path was resolved by: walking back through bindings
     * and value-keeping calls, the nearest `join` / `resolve` of several
     * segments, or else the earliest value-keeping call. Null when the path
     * was not resolved.
     */
    const resolvedRoot = (node: TSESTree.Node, current: PathBindings): TSESTree.Node | null => {
      let value: TSESTree.Node = node;
      let root: TSESTree.Node | null = null;
      for (let depth = 0; depth < MAX_DEPTH * 2; depth += 1) {
        const inner = peel(value);
        if (inner.type === AST_NODE_TYPES.Identifier) {
          // A `with` object may stand in for the binding, so the read may not
          // hold what the binding was given: no resolved path, no test of it.
          if (readShadowedByWith(inner, sourceCode)) {
            return null;
          }
          // A `let` written once in a callback or a destructured literal holds it too.
          const init = singleInitializer(inner, sourceCode) ?? flowStep(inner, inner, sourceCode)?.node ?? null;
          if (init === null) {
            return root;
          }
          value = init;
          continue;
        }
        const step = pathStep(inner, current);
        if (step === null) {
          return root;
        }
        if (step.kind === 'builder') {
          return inner;
        }
        root = inner;
        value = step.arg;
      }
      return root;
    };

    /** True when `parent` hands `child`'s path value on unchanged. */
    const keepsValue = (parent: TSESTree.Node, child: TSESTree.Node, current: PathBindings): boolean => {
      switch (parent.type) {
        case AST_NODE_TYPES.TSAsExpression:
        case AST_NODE_TYPES.TSNonNullExpression:
        case AST_NODE_TYPES.TSSatisfiesExpression:
        case AST_NODE_TYPES.TSTypeAssertion:
        case AST_NODE_TYPES.AwaitExpression:
        case AST_NODE_TYPES.ChainExpression:
          return true;
        default: {
          const step = pathStep(parent, current);
          return step?.kind === 'wrap' && step.arg === child;
        }
      }
    };

    /**
     * The `let` that `parent` writes `child` into when that is its only write
     * (`let p; [x].forEach((v) => { p = resolve(base, v); })`), else undefined.
     */
    const writtenOnceBy = (parent: TSESTree.Node | undefined, child: TSESTree.Node): Variable | undefined => {
      if (
        parent?.type !== AST_NODE_TYPES.AssignmentExpression ||
        parent.operator !== '=' ||
        parent.right !== child ||
        parent.left.type !== AST_NODE_TYPES.Identifier
      ) {
        return undefined;
      }
      const variable = findVariable(sourceCode.getScope(parent.left), parent.left);
      return variable !== null && flowStep(parent.left, parent.left, sourceCode)?.node === child
        ? variable
        : undefined;
    };

    /**
     * Every node holding the resolved value: the root call, and the reads of
     * each binding it is stored in through value-keeping calls, transitively.
     * Null when one of those bindings is reassigned.
     */
    const resolvedValues = (root: TSESTree.Node, current: PathBindings): Set<TSESTree.Node> | null => {
      const nodes = new Set<TSESTree.Node>([root]);
      const queue: TSESTree.Node[] = [root];
      const seen = new Set<Variable>();
      for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
        let child: TSESTree.Node = node;
        let parent = node.parent;
        while (parent != null && keepsValue(parent, child, current)) {
          child = parent;
          parent = parent.parent;
        }
        const variable =
          parent?.type === AST_NODE_TYPES.VariableDeclarator &&
          parent.init === child &&
          parent.id.type === AST_NODE_TYPES.Identifier
            ? sourceCode.getDeclaredVariables(parent)[0]
            : writtenOnceBy(parent, child);
        if (variable === undefined || seen.has(variable)) {
          continue;
        }
        if (
          variable.references.some(
            (reference) =>
              reference.isWrite() && reference.init !== true && reference.identifier.parent !== parent,
          )
        ) {
          return null;
        }
        seen.add(variable);
        for (const reference of variable.references) {
          if (reference.isRead()) {
            nodes.add(reference.identifier);
            queue.push(reference.identifier);
          }
        }
      }
      return nodes;
    };

    // -----------------------------------------------------------------------
    // Containment tests (shared with electron `no-renderer-setting-to-fs`)
    // -----------------------------------------------------------------------

    /** True when `node` holds the resolved value, directly or through a value-keeping call. */
    const holdsResolved = (
      raw: TSESTree.Node,
      values: ReadonlySet<TSESTree.Node>,
      current: PathBindings,
    ): boolean => {
      let node = peel(raw);
      for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
        if (values.has(node)) {
          return true;
        }
        const step = pathStep(node, current);
        if (step?.kind !== 'wrap') {
          return false;
        }
        node = peel(step.arg);
      }
      return false;
    };

    /** A configured guard call that takes the resolved value (`isInside(base, resolved)`). */
    const guardCall = (
      term: TSESTree.Node,
      values: ReadonlySet<TSESTree.Node>,
      current: PathBindings,
    ): boolean => {
      const node = peel(term);
      if (node.type !== AST_NODE_TYPES.CallExpression) {
        return false;
      }
      const callee = peel(node.callee);
      const name =
        callee.type === AST_NODE_TYPES.Identifier
          ? callee.name
          : callee.type === AST_NODE_TYPES.MemberExpression
            ? propertyName(callee)
            : null;
      return (
        name !== null && guards.has(name) && node.arguments.some((arg) => holdsResolved(arg, values, current))
      );
    };

    /** What the shared matcher needs to know about the value `values` hold. */
    const containmentContext = (
      values: ReadonlySet<TSESTree.Node>,
      current: PathBindings,
    ): PathContainmentContext => ({
      sourceCode,
      pathFunction: (callee) => pathFunction(callee, current),
      isPathSep: (node) => isPathSep(node, current),
      holdsResolved: (node) => holdsResolved(node, values, current),
      // A base the requester picks proves nothing, and neither does one a
      // `with` object may stand in for (see `readsShadowedByWith`).
      fixedBase: (node) =>
        !readsShadowedByWith(node, sourceCode) && requestSourceOf(node, node, taintFor(current), sourceCode) === null,
      isGuardCall: (node) => guardCall(node, values, current),
    });

    /** True when a containment test on `values` decides whether `node` runs. */
    const guardedAt = (node: TSESTree.Node, values: ReadonlySet<TSESTree.Node>, current: PathBindings): boolean => {
      const shared = containmentContext(values, current);
      const guard = containmentGuard(shared);
      return (
        isGuardedBefore(node, guard, sourceCode) ||
        isGuardedByLogicalBefore(node, guard, sourceCode) ||
        isAssertedBefore(node, shared)
      );
    };

    /** True when a containment test on the value `root` resolved decides whether `sink` runs. */
    const containedAt = (root: TSESTree.Node, sink: TSESTree.Node, current: PathBindings): boolean => {
      const values = resolvedValues(root, current);
      return values !== null && guardedAt(sink, values, current);
    };

    /**
     * True when a containment test on the value `root` resolved decides
     * whether some later read of it runs (the join check), or exits the
     * function's block when it is outside: a test whose result is ignored,
     * guards other code or sits in a nested function does not.
     */
    const guardsAUse = (root: TSESTree.Node, current: PathBindings): boolean => {
      const values = resolvedValues(root, current);
      if (values === null) {
        return false;
      }
      if ([...values].some((node) => node !== root && guardedAt(node, values, current))) {
        return true;
      }
      const guard = containmentGuard(containmentContext(values, current));
      const owner = enclosingFunction(root);
      return walkSome(
        scopeOf(root),
        sourceCode.visitorKeys,
        (candidate) =>
          candidate.type === AST_NODE_TYPES.IfStatement &&
          candidate.range[0] > root.range[1] &&
          enclosingFunction(candidate) === owner &&
          isExitGuard(candidate, guard, sourceCode),
      );
    };

    /**
     * True when the function holding `root` has a containment test of its
     * value anywhere, whatever decides on its result. Only used to report each
     * unchecked value once: with no test at all, at the join; with a test
     * that guards nothing, at each fs sink it reaches (`feedsFsSink`).
     */
    const testedAnywhere = (root: TSESTree.Node, current: PathBindings): boolean => {
      const values = resolvedValues(root, current);
      if (values === null) {
        return false;
      }
      const shared = containmentContext(values, current);
      return walkSome(
        scopeOf(root),
        sourceCode.visitorKeys,
        (candidate) =>
          (candidate.type === AST_NODE_TYPES.CallExpression ||
            candidate.type === AST_NODE_TYPES.LogicalExpression ||
            candidate.type === AST_NODE_TYPES.UnaryExpression) &&
          (holdsInside(candidate, shared) || failsOutside(candidate, shared)),
      );
    };

    /** True when `value` is written inside the path argument of an fs sink call (`readFile(join(dir, name))`). */
    const inSinkPath = (value: TSESTree.Node, current: PathBindings): boolean => {
      const chain: TSESTree.Node[] = [];
      for (let node: TSESTree.Node | undefined = value; node != null; node = node.parent) {
        if (
          node.type === AST_NODE_TYPES.FunctionDeclaration ||
          node.type === AST_NODE_TYPES.FunctionExpression ||
          node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
          node.type.endsWith('Statement') ||
          node.type.endsWith('Declaration')
        ) {
          return false;
        }
        if (node.type === AST_NODE_TYPES.CallExpression) {
          const paths = sinkPaths(node, current).groups.flat();
          if (paths.some((path) => chain.includes(path))) {
            return true;
          }
        }
        chain.push(node);
      }
      return false;
    };

    /** True when a read of the value `root` resolved is part of the path of an fs sink. */
    const feedsFsSink = (root: TSESTree.Node, current: PathBindings): boolean => {
      const values = resolvedValues(root, current);
      return values !== null && [...values].some((value) => inSinkPath(value, current));
    };

    /** True when the join check reports `root` (see `testedAnywhere`). */
    const reportedAtJoin = (root: TSESTree.Node, current: PathBindings): boolean =>
      !testedAnywhere(root, current) || (!guardsAUse(root, current) && !feedsFsSink(root, current));

    // -----------------------------------------------------------------------
    // Sinks
    // -----------------------------------------------------------------------

    const taintFor = (current: PathBindings): TaintOptions => {
      if (taintOptions !== null) {
        return taintOptions;
      }
      const modules = [...current.modules];
      const named = (fn: string): string[] =>
        [...current.pathFunctions].filter(([, imported]) => imported === fn).map(([local]) => local);
      taintOptions = {
        requestObjects,
        handlerRequests: true,
        elementCallbacks: true,
        context: 'path',
        // `extname` keeps only the last `.ext` of the base name: never `..`, no separator.
        sanitizers: new Set([
          ...named('extname'),
          ...modules.map((name) => `${name}.extname`),
          ...(options.sanitizers ?? []).map((name) => name.replace(/\s+/gu, '').replace(/\(\)$/u, '')),
        ]),
        segmentSanitizers: new Set([...named('basename'), ...modules.map((name) => `${name}.basename`)]),
        preservingCalls: new Set(
          ['join', 'resolve', 'normalize'].flatMap((fn) => [
            ...named(fn),
            ...modules.map((name) => `${name}.${fn}`),
          ]),
        ),
      };
      return taintOptions;
    };

    /** The taint options for a sink: one that acts on a directory also needs a segment refused as empty. */
    const taintForSink = (method: string, current: PathBindings): TaintOptions =>
      actsOnDirectory(method) ? { ...taintFor(current), refuseEmptySegment: true } : taintFor(current);

    /**
     * The input that reaches the path argument `pathArgument` of `sink`
     * unchecked, or null. With `helperParameters`, those bindings are the
     * input followed instead of request objects.
     */
    const uncheckedSource = (
      pathArgument: TSESTree.Node,
      sink: TSESTree.CallExpression,
      method: string,
      current: PathBindings,
      helperParameters?: ReadonlySet<Variable>,
    ): TSESTree.Node | null => {
      const root = resolvedRoot(pathArgument, current);
      if (root !== null) {
        if (containedAt(root, sink, current)) {
          return null;
        }
        // A direct request argument of a join is already reported at the join.
        // One read through a looser move (a destructured binding, a spread
        // copy) is reported there too, and the sink still answers for itself.
        if (
          helperParameters === undefined &&
          root.type === AST_NODE_TYPES.CallExpression &&
          pathStep(root, current)?.kind === 'builder' &&
          requestSource(root, requestObjects, sourceCode)?.loose === false &&
          !testedAnywhere(root, current)
        ) {
          return null;
        }
      }
      // A resolved path read further on (`[full][0]`, `{ value: full }.value`) keeps its test.
      const contained = (node: TSESTree.Identifier): boolean => {
        const held = resolvedRoot(node, current);
        return held !== null && containedAt(held, sink, current);
      };
      const base = { ...taintForSink(method, current), contained };
      const taint: TaintOptions =
        helperParameters === undefined
          ? base
          : { ...base, requestObjects: new Set(), sourceVariables: helperParameters };
      return requestSourceOf(pathArgument, sink, taint, sourceCode);
    };

    /**
     * True for a root that confines nothing: `'/'`, `''` (Express then
     * serves the path as is), `null` or `undefined`, `path.sep`, the working
     * directory (`'.'`, `'.//'`, `process.cwd()`, `path.resolve()`,
     * `path.join()`), anything built of such parts only (a `resolve` /
     * `join` / `normalize` of them, a template, a `+`, a `'...'.concat(...)`
     * or a `[...].join('...')` of them: `` `${process.cwd()}` ``,
     * `process.cwd() + '/'`), or an environment variable that may be unset
     * or empty.
     */
    const isWeakRoot = (raw: TSESTree.Node, current: PathBindings, depth = 0): boolean => {
      if (depth > MAX_DEPTH) {
        return false;
      }
      const node = peel(raw);
      switch (node.type) {
        case AST_NODE_TYPES.Literal:
          return node.value === null || (typeof node.value === 'string' && isWeakRootText(node.value));
        case AST_NODE_TYPES.TemplateLiteral:
          // Weak parts may still add up to `..`; calling that weak only checks the served path too.
          return (
            node.quasis.every((quasi) => isWeakRootText(quasi.value.cooked ?? 'x')) &&
            node.expressions.every((expression) => isWeakRoot(expression, current, depth + 1))
          );
        case AST_NODE_TYPES.BinaryExpression:
          return (
            node.operator === '+' &&
            isWeakRoot(node.left, current, depth + 1) &&
            isWeakRoot(node.right, current, depth + 1)
          );
        case AST_NODE_TYPES.CallExpression: {
          if (isProcessCwd(node, sourceCode)) {
            return true;
          }
          // A string built by method from weak parts: `''.concat(process.cwd())`, `['.', ''].join('/')`.
          const pieces = stringPieces(node, sourceCode);
          if (pieces !== null) {
            return pieces.every((piece) =>
              typeof piece === 'string' ? isWeakRootText(piece) : isWeakRoot(piece, current, depth + 1),
            );
          }
          // `path.resolve()`, `path.join()`, `path.resolve('.')`, `path.join(process.cwd())`: built only
          // from weak parts. `path.normalize()` with no argument throws.
          const fn = pathFunction(node.callee, current);
          return (
            (fn === 'resolve' || fn === 'join' || fn === 'normalize') &&
            (fn !== 'normalize' || node.arguments.length > 0) &&
            node.arguments.every(
              (arg) => arg.type !== AST_NODE_TYPES.SpreadElement && isWeakRoot(arg, current, depth + 1),
            )
          );
        }
        case AST_NODE_TYPES.Identifier: {
          if (node.name === 'undefined') {
            const variable = findVariable(sourceCode.getScope(node), node);
            if (variable === null || variable.defs.length === 0) {
              return true;
            }
          }
          const init = singleInitializer(node, sourceCode);
          return init !== null && isWeakRoot(init, current, depth + 1);
        }
        case AST_NODE_TYPES.MemberExpression:
          return isPathSep(node, current) || isProcessEnvRead(node);
        case AST_NODE_TYPES.LogicalExpression:
          // `env.X || '/srv'` falls back when unset or empty; `env.X ?? '/srv'` keeps an empty one.
          return (
            isWeakRoot(node.right, current, depth + 1) ||
            (node.operator !== '||' && isWeakRoot(node.left, current, depth + 1))
          );
        case AST_NODE_TYPES.ConditionalExpression:
          return isWeakRoot(node.consequent, current, depth + 1) || isWeakRoot(node.alternate, current, depth + 1);
        default:
          return false;
      }
    };

    /** `process.env.X` or `process.env['X']`. */
    const isProcessEnvRead = (node: TSESTree.MemberExpression): boolean => {
      const owner = peel(node.object);
      if (owner.type !== AST_NODE_TYPES.MemberExpression || propertyName(owner) !== 'env') {
        return false;
      }
      const root = peel(owner.object);
      if (root.type !== AST_NODE_TYPES.Identifier || root.name !== 'process') {
        return false;
      }
      const variable = findVariable(sourceCode.getScope(root), root);
      return variable === null || variable.defs.length === 0;
    };

    /**
     * The path arguments of a filesystem call to check, in groups that report
     * once: a root that confines nothing is checked together with the file it
     * serves.
     */
    const sinkPaths = (
      node: TSESTree.CallExpression,
      current: PathBindings,
    ): { method: string; groups: TSESTree.Node[][] } => {
      const { method, paths, confines } = fsPathArguments(node, current, isResponse);
      const groups: TSESTree.Node[][] = [];
      const seen = new Set<TSESTree.Node>();
      for (const path of paths) {
        const file = confines.get(path);
        const group = file !== undefined && isWeakRoot(path, current) ? [path, file] : [path];
        const fresh = group.filter((member) => !seen.has(member));
        fresh.forEach((member) => seen.add(member));
        if (fresh.length > 0) {
          groups.push(fresh);
        }
      }
      return { method, groups };
    };

    const checkFsCall = (node: TSESTree.CallExpression, current: PathBindings): void => {
      const { method, groups } = sinkPaths(node, current);
      // `realpath` whose result is then tested is how containment is checked
      // against symbolic links, not a use of the path.
      if (REALPATH.has(method) && guardsAUse(node, current)) {
        return;
      }
      for (const group of groups) {
        for (const pathArgument of group) {
          const source = uncheckedSource(pathArgument, node, method, current);
          if (source === null || hatched(node)) {
            continue;
          }
          context.report({
            node: pathArgument,
            messageId: 'unguardedFsPath',
            data: { source: sourceCode.getText(source), method },
          });
          break;
        }
      }
    };

    /**
     * For a local function, the parameters it passes unchecked to an fs sink
     * path, by position, with the fs function they reach: straight to the
     * sink, or as an argument of another local function that passes it on.
     * Functions that call each other are read again until nothing new is
     * found, so a function met while it is still being read is never left
     * with a partial answer. For a destructured parameter, `keys` names the
     * top-level properties whose bindings reach it (null: the whole argument).
     */
    const helperSinks = (fn: FunctionNode, current: PathBindings): Map<number, HelperSink> => {
      if (settledHelpers.has(fn)) {
        return helperCache.get(fn) ?? new Map<number, HelperSink>();
      }
      if (helperPass !== null) {
        return readHelper(fn, current, helperPass);
      }
      // Each pass reads every function reached once, with what the pass before found for the ones
      // still being read. Sinks only add up, so the passes end.
      for (;;) {
        const pass = { seen: new Set<FunctionNode>(), changed: false };
        helperPass = pass;
        try {
          readHelper(fn, current, pass);
        } finally {
          helperPass = null;
        }
        if (!pass.changed) {
          pass.seen.forEach((read) => settledHelpers.add(read));
          return helperCache.get(fn) ?? new Map<number, HelperSink>();
        }
      }
    };

    /** One reading of `fn` within a pass (see `helperSinks`); a function already read in this pass gives what it found. */
    const readHelper = (fn: FunctionNode, current: PathBindings, pass: HelperPass): Map<number, HelperSink> => {
      const before = helperCache.get(fn);
      if (pass.seen.has(fn)) {
        return before ?? new Map<number, HelperSink>();
      }
      pass.seen.add(fn);
      const found = directHelperSinks(fn, current);
      // Keep what earlier passes found: a reading taken mid-cycle may see less.
      for (const [index, sink] of before ?? []) {
        const now = found.get(index);
        if (now === undefined) {
          found.set(index, sink);
        } else if (now.keys !== null && sink.keys !== null) {
          found.set(index, { method: sink.method, keys: new Set([...sink.keys, ...now.keys]) });
        } else {
          found.set(index, { method: sink.method, keys: null });
        }
      }
      const same =
        before !== undefined &&
        before.size === found.size &&
        [...found].every(([index, sink]) => {
          const old = before.get(index);
          return (
            old !== undefined &&
            (old.keys === null) === (sink.keys === null) &&
            (old.keys?.size ?? 0) === (sink.keys?.size ?? 0)
          );
        });
      if (!same) {
        pass.changed = true;
      }
      helperCache.set(fn, found);
      return found;
    };

    const directHelperSinks = (fn: FunctionNode, current: PathBindings): Map<number, HelperSink> => {
      const result = new Map<number, HelperSink>();
      const parameters = new Map<Variable, { index: number; key: string | null }>();
      const declared = sourceCode.getDeclaredVariables(fn);
      fn.params.forEach((param, index) => {
        const id = param.type === AST_NODE_TYPES.AssignmentPattern ? param.left : param;
        if (id.type === AST_NODE_TYPES.Identifier) {
          // A request object parameter is reported inside the function already.
          const variable = requestObjects.has(id.name)
            ? undefined
            : declared.find((candidate) => candidate.name === id.name);
          if (variable !== undefined) {
            parameters.set(variable, { index, key: null });
          }
          return;
        }
        // `function read({ name })`, `([first])`: every binding the pattern declares.
        for (const variable of declared) {
          const name = variable.defs[0]?.name;
          if (
            name?.type !== AST_NODE_TYPES.Identifier ||
            name.range[0] < id.range[0] ||
            name.range[1] > id.range[1] ||
            isRequestFieldParameter(variable)
          ) {
            continue;
          }
          parameters.set(variable, { index, key: topLevelKey(id, name) });
        }
      });
      if (parameters.size === 0) {
        return result;
      }
      /** Records each parameter that reaches `pathArgument`, a path of `method` at `sink`, unchecked. */
      const record = (pathArgument: TSESTree.Node, sink: TSESTree.CallExpression, method: string): void => {
        // One parameter at a time: a path built from two of them names both.
        for (const [variable, { index, key }] of parameters) {
          const found = result.get(index);
          if (found !== undefined && (found.keys === null || (key !== null && found.keys.has(key)))) {
            continue;
          }
          const source = uncheckedSource(pathArgument, sink, method, current, new Set([variable]));
          if (
            source?.type !== AST_NODE_TYPES.Identifier ||
            findVariable(sourceCode.getScope(source), source) !== variable
          ) {
            continue;
          }
          const keys = key === null || found?.keys === null ? null : new Set([...(found?.keys ?? []), key]);
          result.set(index, { method: found?.method ?? method, keys });
        }
      };
      walkSome(fn.body, sourceCode.visitorKeys, (candidate) => {
        if (candidate.type !== AST_NODE_TYPES.CallExpression || hatched(candidate)) {
          return false;
        }
        const { method, groups } = sinkPaths(candidate, current);
        for (const pathArgument of groups.flat()) {
          record(pathArgument, candidate, method);
        }
        // A parameter handed on to another local function that passes it to a sink.
        for (const site of callSites(candidate)) {
          if (site.fn === fn) {
            continue;
          }
          for (const [index, inner] of helperSinks(site.fn, current)) {
            for (const arg of site.at(index)) {
              for (const part of reachingParts(arg, inner.keys)) {
                record(part, candidate, inner.method);
              }
            }
          }
        }
        return false;
      });
      return result;
    };

    // -----------------------------------------------------------------------
    // Calls of local functions
    // -----------------------------------------------------------------------

    /** A local function and the arguments already bound to it (`read.bind(null, dir)`). */
    interface FunctionRef {
      readonly fn: FunctionNode;
      readonly bound: ArgumentPositions;
    }

    /** A call that runs a local function: the function, and the expressions that may fill each parameter. */
    interface CallSite {
      readonly fn: FunctionNode;
      /** The expressions that may be parameter `index`; past a spread of unknown length, every later argument. */
      readonly at: (index: number) => TSESTree.Expression[];
      /** What the report names as the helper. */
      readonly name: TSESTree.Node;
    }

    const NO_ARGUMENTS: ArgumentPositions = { known: [], unknown: [] };

    const isFunction = (node: TSESTree.Node): node is FunctionNode =>
      node.type === AST_NODE_TYPES.FunctionDeclaration ||
      node.type === AST_NODE_TYPES.FunctionExpression ||
      node.type === AST_NODE_TYPES.ArrowFunctionExpression;

    /** The arguments of a call after its first (`this` of `call`, `bind`). */
    const afterThis = (args: readonly TSESTree.CallExpressionArgument[]): ArgumentPositions => {
      const positions = positionalArguments(args);
      return positions.known.length > 0
        ? { known: positions.known.slice(1), unknown: positions.unknown }
        : positions;
    };

    const joined = (first: ArgumentPositions, second: ArgumentPositions): ArgumentPositions =>
      first.unknown.length > 0
        ? { known: first.known, unknown: [...first.unknown, ...second.known, ...second.unknown] }
        : { known: [...first.known, ...second.known], unknown: second.unknown };

    /** The method `name` a class body declares once, as a function, else null. */
    const classMethod = (body: TSESTree.ClassBody, name: string, isStatic: boolean): FunctionNode | null => {
      const found = body.body.filter(
        (member): member is TSESTree.MethodDefinition | TSESTree.PropertyDefinition =>
          (member.type === AST_NODE_TYPES.MethodDefinition || member.type === AST_NODE_TYPES.PropertyDefinition) &&
          member.static === isStatic &&
          !member.computed &&
          member.key.type === AST_NODE_TYPES.Identifier &&
          member.key.name === name,
      );
      const [only] = found;
      if (found.length !== 1 || only === undefined) {
        return null;
      }
      if (only.type === AST_NODE_TYPES.MethodDefinition) {
        return only.kind === 'method' && isFunction(only.value) ? only.value : null;
      }
      const value = only.value === null ? null : peel(only.value);
      return value !== null && isFunction(value) ? value : null;
    };

    /** The class member that `this` belongs to at `node`, with whether it is static. */
    const thisClass = (node: TSESTree.Node): { body: TSESTree.ClassBody; isStatic: boolean } | null => {
      for (let current: TSESTree.Node | undefined = node.parent; current != null; current = current.parent) {
        if (
          (current.type === AST_NODE_TYPES.MethodDefinition || current.type === AST_NODE_TYPES.PropertyDefinition) &&
          current.parent.type === AST_NODE_TYPES.ClassBody
        ) {
          return { body: current.parent, isStatic: current.static };
        }
        // `this` in a plain function is not the class instance.
        if (
          (current.type === AST_NODE_TYPES.FunctionDeclaration || current.type === AST_NODE_TYPES.FunctionExpression) &&
          current.parent.type !== AST_NODE_TYPES.MethodDefinition
        ) {
          return null;
        }
      }
      return null;
    };

    /** The class a name is bound to, by a declaration or a `const`, else null. */
    const classOf = (node: TSESTree.Identifier): TSESTree.ClassBody | null => {
      const variable = findVariable(sourceCode.getScope(node), node);
      const def = variable?.defs[0];
      if (variable == null || variable.defs.length !== 1 || def === undefined) {
        return null;
      }
      if (def.type === 'ClassName' && def.node.type === AST_NODE_TYPES.ClassDeclaration) {
        return def.node.body;
      }
      const init = def.type === 'Variable' && def.node.init != null ? peel(def.node.init) : null;
      return init?.type === AST_NODE_TYPES.ClassExpression ? init.body : null;
    };

    /** The function an object literal holds under `name` (the last such property), else null. */
    const literalMethod = (literal: TSESTree.ObjectExpression, name: string): FunctionNode | null => {
      for (let i = literal.properties.length - 1; i >= 0; i -= 1) {
        const property = literal.properties[i];
        if (property?.type !== AST_NODE_TYPES.Property || property.computed) {
          continue;
        }
        const key =
          property.key.type === AST_NODE_TYPES.Identifier
            ? property.key.name
            : property.key.type === AST_NODE_TYPES.Literal
              ? String(property.key.value)
              : null;
        if (key === name) {
          const value = peel(property.value);
          return isFunction(value) ? value : null;
        }
      }
      return null;
    };

    /**
     * The local function an expression is: a function written in place, a
     * declaration, a binding written only by its declaration that holds one
     * (also through another name, `const r = read`), `read.bind(thisArg, ...)`,
     * a method of the class around the call (`this.read`), a static method
     * (`Store.read`) and a function property of an object literal held in a
     * binding written only by its declaration (`svc.read`). Null for anything
     * else: an import, a parameter, a property written later.
     */
    const functionRef = (raw: TSESTree.Node, seen: Set<Variable> = new Set()): FunctionRef | null => {
      const node = peel(raw);
      if (isFunction(node)) {
        return { fn: node, bound: NO_ARGUMENTS };
      }
      if (node.type === AST_NODE_TYPES.CallExpression) {
        // `read.bind(thisArg, a)`.
        const callee = peel(node.callee);
        if (callee.type !== AST_NODE_TYPES.MemberExpression || propertyName(callee) !== 'bind') {
          return null;
        }
        const target = functionRef(callee.object, seen);
        return target === null ? null : { fn: target.fn, bound: joined(target.bound, afterThis(node.arguments)) };
      }
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        const name = propertyName(node);
        const owner = peel(node.object);
        if (name === null) {
          return null;
        }
        let fn: FunctionNode | null = null;
        if (owner.type === AST_NODE_TYPES.ThisExpression) {
          const scope = thisClass(node);
          fn = scope === null ? null : classMethod(scope.body, name, scope.isStatic);
        } else if (owner.type === AST_NODE_TYPES.Identifier) {
          const body = classOf(owner);
          const init = body === null ? singleInitializer(owner, sourceCode) : null;
          const literal = init === null ? null : peel(init);
          fn =
            body !== null
              ? classMethod(body, name, true)
              : literal?.type === AST_NODE_TYPES.ObjectExpression
                ? literalMethod(literal, name)
                : null;
        }
        return fn === null ? null : { fn, bound: NO_ARGUMENTS };
      }
      if (node.type !== AST_NODE_TYPES.Identifier) {
        return null;
      }
      const variable = findVariable(sourceCode.getScope(node), node);
      const def = variable?.defs[0];
      // A chain of names is followed to its end, however long; a name met twice ends it.
      if (variable == null || variable.defs.length !== 1 || def === undefined || seen.has(variable)) {
        return null;
      }
      seen.add(variable);
      if (def.type === 'FunctionName' && def.node.type === AST_NODE_TYPES.FunctionDeclaration) {
        return { fn: def.node, bound: NO_ARGUMENTS };
      }
      if (
        def.type !== 'Variable' ||
        def.node.id.type !== AST_NODE_TYPES.Identifier ||
        def.node.init == null ||
        variable.references.some((reference) => reference.isWrite() && reference.init !== true)
      ) {
        return null;
      }
      return functionRef(def.node.init, seen);
    };

    const slots =
      (positions: ArgumentPositions) =>
      (index: number): TSESTree.Expression[] => {
        const known = positions.known[index];
        return known !== undefined ? [known] : positions.unknown;
      };

    /**
     * The local functions a call runs, with their arguments: a plain call
     * (`read(x)`, `(function (n) { ... })(x)`), `read.call(thisArg, x)`,
     * `read.apply(thisArg, [x])`, and a function passed by name to an array
     * method or to `then` (`names.forEach(read)`, `[x].map(read)`,
     * `promise.then(read)`), which receives each element, or the settled
     * value, as its first argument. A callback written in place is not listed:
     * its parameter is followed into its body by the fs sink check.
     */
    const callSites = (node: TSESTree.CallExpression): CallSite[] => {
      const sites: CallSite[] = [];
      const callee = peel(node.callee);
      const method = callee.type === AST_NODE_TYPES.MemberExpression ? propertyName(callee) : null;
      if (callee.type === AST_NODE_TYPES.MemberExpression && (method === 'call' || method === 'apply')) {
        const target = functionRef(callee.object);
        if (target !== null) {
          let passed: ArgumentPositions;
          if (method === 'call') {
            passed = afterThis(node.arguments);
          } else {
            // `apply(thisArg, list)`: the list spread in place.
            const list = positionalArguments(node.arguments).known[1];
            const inner = list === undefined ? null : peel(list);
            passed =
              inner?.type === AST_NODE_TYPES.ArrayExpression
                ? positionalArguments(inner.elements.filter((element) => element !== null))
                : { known: [], unknown: list === undefined ? [] : [list] };
          }
          sites.push({ fn: target.fn, at: slots(joined(target.bound, passed)), name: callee.object });
        }
      }
      const direct = functionRef(node.callee);
      if (direct !== null) {
        sites.push({
          fn: direct.fn,
          at: slots(joined(direct.bound, positionalArguments(node.arguments))),
          name: node.callee,
        });
      }
      // `names.forEach(read)`, `promise.then(read)`: the receiver's elements, or its value, fill the first parameter.
      const [first] = node.arguments;
      if (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        method !== null &&
        (ELEMENT_CALLBACKS.has(method) || method === 'then') &&
        first !== undefined &&
        first.type !== AST_NODE_TYPES.SpreadElement &&
        !isFunction(peel(first))
      ) {
        const callback = functionRef(first);
        if (callback !== null) {
          const receiver = peel(callee.object);
          // An element of an array literal is handed over as it is; anything else is a part of the receiver.
          const elements: TSESTree.Expression[] =
            receiver.type === AST_NODE_TYPES.ArrayExpression && method !== 'then'
              ? receiver.elements.flatMap((element) =>
                  element === null ? [] : [element.type === AST_NODE_TYPES.SpreadElement ? element.argument : element],
                )
              : [callee.object];
          const position = callback.bound.known.length;
          sites.push({
            fn: callback.fn,
            at: (index) =>
              callback.bound.unknown.length > 0
                ? [...callback.bound.unknown, ...elements]
                : index < position
                  ? [callback.bound.known[index] as TSESTree.Expression]
                  : index === position
                    ? elements
                    : [],
            name: first,
          });
        }
      }
      return sites;
    };

    /**
     * The parts of a helper argument that reach its sink: for an object
     * literal passed to a destructured parameter, the values of the keys that
     * reach it; else the whole argument.
     */
    const reachingParts = (arg: TSESTree.Expression, keys: ReadonlySet<string> | null): TSESTree.Node[] => {
      const inner = peel(arg);
      if (
        keys === null ||
        inner.type !== AST_NODE_TYPES.ObjectExpression ||
        inner.properties.some(
          (property) =>
            property.type !== AST_NODE_TYPES.Property ||
            (property.computed && property.key.type !== AST_NODE_TYPES.Literal),
        )
      ) {
        return [arg];
      }
      return inner.properties.flatMap((property) => {
        if (property.type !== AST_NODE_TYPES.Property) {
          return [];
        }
        const name =
          property.key.type === AST_NODE_TYPES.Identifier && !property.computed
            ? property.key.name
            : property.key.type === AST_NODE_TYPES.Literal
              ? String(property.key.value)
              : null;
        return name !== null && keys.has(name) ? [property.value] : [];
      });
    };

    /** How a report names a helper: its text, or its name (else `function`) for one written in place. */
    const helperLabel = (name: TSESTree.Node): string => {
      const inner = peel(name);
      if (!isFunction(inner)) {
        return sourceCode.getText(name);
      }
      return inner.type !== AST_NODE_TYPES.ArrowFunctionExpression && inner.id != null ? inner.id.name : 'function';
    };

    /** True when `value` is written inside an argument that a call hands to a helper's fs path (`load(join(dir, name))`). */
    const inHelperArgument = (value: TSESTree.Node, current: PathBindings): boolean => {
      const chain: TSESTree.Node[] = [value];
      for (let node: TSESTree.Node | undefined = value.parent; node != null; node = node.parent) {
        if (isFunction(node) || node.type.endsWith('Statement') || node.type.endsWith('Declaration')) {
          return false;
        }
        if (node.type === AST_NODE_TYPES.CallExpression) {
          const reaches = callSites(node).some((site) =>
            [...helperSinks(site.fn, current).keys()].some((index) =>
              site.at(index).some((arg) => chain.includes(arg)),
            ),
          );
          if (reaches) {
            return true;
          }
        }
        chain.push(node);
      }
      return false;
    };

    const checkHelperCall = (node: TSESTree.CallExpression, current: PathBindings): void => {
      const reported = new Set<TSESTree.Node>();
      for (const site of callSites(node)) {
        if (site.fn === enclosingFunction(node)) {
          continue;
        }
        for (const [index, { method, keys }] of helperSinks(site.fn, current)) {
          for (const arg of site.at(index)) {
            if (reported.has(arg)) {
              continue;
            }
            for (const part of reachingParts(arg, keys)) {
              const source = requestSourceOf(part, node, taintForSink(method, current), sourceCode);
              if (source === null || hatched(node)) {
                continue;
              }
              reported.add(arg);
              context.report({
                node: arg,
                messageId: 'unguardedFsHelper',
                data: { source: sourceCode.getText(source), helper: helperLabel(site.name), method },
              });
              break;
            }
          }
        }
      }
    };

    return {
      Program(program): void {
        bindings = collectPathBindings(program, sourceCode.visitorKeys);
      },
      CallExpression(node): void {
        if (bindings === null) {
          return;
        }
        checkFsCall(node, bindings);
        checkHelperCall(node, bindings);
        const method = pathFunction(node.callee, bindings);
        if (method === null || !BUILDERS.has(method)) {
          return;
        }
        const source = requestSource(node, requestObjects, sourceCode);
        if (source === null || !reportedAtJoin(node, bindings) || hatched(node)) {
          return;
        }
        // A join written inside the path of an fs call, or inside the argument a helper passes to
        // one, is one place: the fs sink check or the helper check answers for it.
        if (source.loose && (inSinkPath(node, bindings) || inHelperArgument(node, bindings))) {
          return;
        }
        context.report({
          node,
          messageId: 'unguardedPathJoin',
          data: { source: sourceCode.getText(source.node), method },
        });
      },
    };
  },
});
