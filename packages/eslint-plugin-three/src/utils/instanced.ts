import {
  AST_NODE_TYPES,
  calleeName,
  forEachDescendant,
  isFunctionNode,
  type FunctionNode,
  type TSESLint,
  type TSESTree,
} from '@noctcore/eslint-utils';

import { chainKey, logicalParent, resolveVariable, rootIdentifier } from './ast';

/*
 * `InstancedMesh` and `BatchedMesh` both have `setMatrixAt()`, and only the
 * first needs `instanceMatrix.needsUpdate` afterwards. The check here decides
 * whether a receiver is a `BatchedMesh`, from what the file says about the
 * same variable or the same class field. Anything it cannot prove stays "not a
 * BatchedMesh", so the rule that uses it keeps its report.
 */

/** True for a file that names `InstancedMesh` (an import, a type, a `new`) or R3F's `<instancedMesh>`. */
export const NAMES_INSTANCED_MESH = /\bInstancedMesh\b|<instancedMesh\b/u;

/** A receiver whose own name says it is a batch (`batchedMesh`, `this.batch`). */
export const BATCHED_NAME = /batch/iu;

type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

/**
 * What one declaration or write says about the value it stores:
 *
 * - `batched`: a `BatchedMesh` (`new BatchedMesh()`, a value cast to it, a
 *   hook or factory named for it);
 * - `instanced`: an `InstancedMesh`, alone or as one of several outcomes
 *   (`flag ? new BatchedMesh() : new InstancedMesh()`);
 * - `empty`: nothing is stored yet (`null`, `undefined`, no initialiser,
 *   `useRef(null)` for `.current`);
 * - `silent`: a holder the check cannot read (`const state = load()`, asked
 *   about `state.mesh`): it may hold anything there, and only a plain write to
 *   the path settles it;
 * - `kept`: a `??=` / `||=` write, which keeps whatever was there before, so
 *   it settles nothing on a `silent` holder;
 * - `unknown`: a value the file says nothing about (`pool.pop()`), or a write
 *   the check cannot read (destructuring, a loop variable, `+=`).
 */
type Evidence = 'batched' | 'instanced' | 'empty' | 'silent' | 'kept' | 'unknown';

/** The nearest class body around `node`, or null. */
export function nearestClassBody(node: TSESTree.Node): TSESTree.ClassBody | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (current.type === AST_NODE_TYPES.ClassBody) return current;
  }
  return null;
}

/** Assignments whose right side is the value stored (when one is stored at all). */
const STORING_OPERATORS = new Set(['=', '??=', '||=']);

/** Hooks that return a ref object: the value is at `.current`. */
const REF_HOOKS = new Set(['useRef', 'createRef']);
/** Hooks that return the value their first argument (or its return value) gives. */
const VALUE_HOOKS = new Set(['useMemo', 'useState']);
/** Type names of a ref object, whose one type argument is the type of `.current`. */
const REF_TYPES = new Set(['RefObject', 'MutableRefObject']);

/**
 * A call that builds a `BatchedMesh` by its name alone: the hooks
 * `useBatchedMesh` (the value) and `useBatchedMeshRef` (its `.current`), and
 * the factories `createBatchedMesh`, `makeBatchedMesh` and `buildBatchedMesh`.
 * The names are exact: `useNonBatchedMesh`, a predicate (`isBatchedMesh`), a
 * counter or a getter of something else is not one.
 */
const BATCHED_HOOK = /^useBatchedMesh(?:Ref)?$/u;
const BATCHED_FACTORY = /^(?:create|make|build)BatchedMesh$/u;

/** The last name of a type reference (`BatchedMesh` for `THREE.BatchedMesh`), else null. */
function typeReferenceName(node: TSESTree.TypeNode): string | null {
  if (node.type !== AST_NODE_TYPES.TSTypeReference) return null;
  const name = node.typeName;
  if (name.type === AST_NODE_TYPES.Identifier) return name.name;
  return name.type === AST_NODE_TYPES.TSQualifiedName ? name.right.name : null;
}

/** The one member of `T | null | undefined` that is not `null` or `undefined`, else null. */
function nonNullMember(node: TSESTree.TypeNode): TSESTree.TypeNode | null {
  if (node.type !== AST_NODE_TYPES.TSUnionType) return node;
  const rest = node.types.filter(
    (member) =>
      member.type !== AST_NODE_TYPES.TSNullKeyword && member.type !== AST_NODE_TYPES.TSUndefinedKeyword,
  );
  return rest.length === 1 ? (rest[0] ?? null) : null;
}

/** True for the type `BatchedMesh` itself, optionally `| null | undefined`. No generic, no other union. */
function isBatchedType(node: TSESTree.TypeNode | null | undefined): boolean {
  if (node == null) return false;
  const member = nonNullMember(node);
  if (member === null || member.type !== AST_NODE_TYPES.TSTypeReference) return false;
  return typeReferenceName(member) === 'BatchedMesh' && member.typeArguments === undefined;
}

/** True for `RefObject<BatchedMesh>` and `MutableRefObject<BatchedMesh | null>`. */
function isBatchedRefType(node: TSESTree.TypeNode | null | undefined): boolean {
  if (node == null) return false;
  const member = nonNullMember(node);
  if (member === null || member.type !== AST_NODE_TYPES.TSTypeReference) return false;
  const args = member.typeArguments?.params ?? [];
  return REF_TYPES.has(typeReferenceName(member) ?? '') && args.length === 1 && isBatchedType(args[0]);
}

/**
 * True when a type annotation says the value at `path` is a `BatchedMesh`:
 * the annotation is that type (for the variable itself), or a ref object of it
 * (for `.current`). Any other shape (`Exclude<AnyMesh, BatchedMesh>`, a union
 * with another class, a conditional type) says nothing.
 */
function isTypedBatched(annotation: TSESTree.TSTypeAnnotation | undefined, path: readonly string[]): boolean {
  const type = annotation?.typeAnnotation;
  if (path.length === 0) return isBatchedType(type);
  return path.length === 1 && path[0] === 'current' && isBatchedRefType(type);
}

function isNullish(node: TSESTree.Node): boolean {
  return (
    (node.type === AST_NODE_TYPES.Literal && node.value === null) ||
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined')
  );
}

/** One answer for a value with two possible outcomes (`a ? b : c`, `a ?? b`). */
function both(a: Evidence, b: Evidence): Evidence {
  if (a === 'instanced' || b === 'instanced') return 'instanced';
  return a === 'batched' && b === 'batched' ? 'batched' : 'unknown';
}

/**
 * How `node` is written to, when it is the target of a write:
 *
 * - an `AssignmentExpression` for `node = value` (any operator);
 * - `'other'` for a write with no value to read: a destructuring target
 *   (`[node] = pool`, `({ mesh: node } = next())`), a `for (node of ...)` /
 *   `for (node in ...)` variable, `node++`, `delete node`;
 * - null when `node` is only read.
 */
function writeOf(node: TSESTree.Node): TSESTree.AssignmentExpression | 'other' | null {
  const { parent, child } = logicalParent(node);
  switch (parent.type) {
    case AST_NODE_TYPES.AssignmentExpression:
      return parent.left === child ? parent : null;
    case AST_NODE_TYPES.UpdateExpression:
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return 'other';
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === 'delete' ? 'other' : null;
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.left === child ? 'other' : null;
    case AST_NODE_TYPES.Property:
      return parent.value === child && parent.parent.type === AST_NODE_TYPES.ObjectPattern ? 'other' : null;
    case AST_NODE_TYPES.ForOfStatement:
    case AST_NODE_TYPES.ForInStatement:
      return parent.left === child ? 'other' : null;
    default:
      return null;
  }
}

/**
 * True when `node`, an object that holds the mesh (`ref` of `ref.current`,
 * `this` of `this.mesh`), is handed to something that can fill it without an
 * assignment the check would see: the target of `Object.assign()`, or a direct
 * alias (`const self = this`, `holder = meshes`).
 *
 * A holder passed to any other call is not followed: `scene.add(this)`,
 * helpers and GUI bindings receive holders everywhere and almost never replace
 * the mesh inside, so following them would report nearly every class. An alias
 * made any other way is not followed either: `const [h] = [meshes]`,
 * `const h = flag ? meshes : other`, `const reg = { m: meshes }`.
 */
function holderEscapes(node: TSESTree.Node): boolean {
  const { parent, child } = logicalParent(node);
  if (parent.type === AST_NODE_TYPES.CallExpression) {
    return parent.arguments[0] === child && chainKey(parent.callee) === 'Object.assign';
  }
  if (parent.type === AST_NODE_TYPES.VariableDeclarator) {
    return parent.init === child && parent.id.type === AST_NODE_TYPES.Identifier;
  }
  return (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.right === child &&
    parent.left.type !== AST_NODE_TYPES.ObjectPattern &&
    parent.left.type !== AST_NODE_TYPES.ArrayPattern
  );
}

/**
 * Builds the check: true when the receiver of a `setMatrixAt()` call is known
 * to be a `BatchedMesh`.
 *
 * The receiver is resolved, never matched by text. For `x`, `x.current` or
 * `x.a.b` the root `x` is found through scope, and only that variable counts.
 * For `this.x` and `this.#x` only the same class counts, then, for a public
 * field the class says nothing about, the classes it extends in the same file.
 *
 * What is read, for the variable or field:
 *
 * - its declaration: the type annotation, when it is `BatchedMesh` itself
 *   (or `RefObject<BatchedMesh>` for `.current`), and the initialiser, read by
 *   shape (`valueAt` below);
 * - every write to the same chain: a plain `=`, `??=` or `||=` is read like an
 *   initialiser; any other write (destructuring, a loop variable, `+=`,
 *   `delete`) is unknown;
 * - every write to a shorter chain (`meshes = load()` for `meshes.props`,
 *   `this.a = ...` for `this.a.b`), which replaces the holder: an object
 *   literal is read for the path, anything else is unknown;
 * - `Object.assign(holder, ...)` and an alias of the holder, both unknown.
 *
 * The answer is yes when no source says `InstancedMesh` and either the
 * declaration is typed as a `BatchedMesh` (the type then speaks for every
 * value the file cannot read), or at least one source says `BatchedMesh` and
 * none is unknown.
 */
export function createBatchedMeshCheck(context: RuleContext): (object: TSESTree.Node) => boolean {
  const sourceCode = context.sourceCode;
  const keys = sourceCode.visitorKeys;

  /** True when a type names `InstancedMesh` anywhere (`BatchedMesh | InstancedMesh`). */
  const namesInstanced = (type: TSESTree.Node): boolean => {
    let found = false;
    forEachDescendant(type, keys, (node) => {
      if (node.type === AST_NODE_TYPES.Identifier && node.name === 'InstancedMesh') found = true;
    });
    return found;
  };

  /** What the `return` statements of a function say; nested functions are not read. */
  const returnedAt = (fn: FunctionNode, path: readonly string[], strict: boolean): Evidence => {
    if (fn.body.type !== AST_NODE_TYPES.BlockStatement) return valueAt(fn.body, path, strict);
    const results: Evidence[] = [];
    const visit = (node: TSESTree.Node): void => {
      if (isFunctionNode(node)) return;
      if (node.type === AST_NODE_TYPES.ReturnStatement) {
        results.push(node.argument === null ? 'unknown' : valueAt(node.argument, path, strict));
      }
      for (const key of keys[node.type] ?? []) {
        const value: unknown = Reflect.get(node, key);
        for (const child of Array.isArray(value) ? value : [value]) {
          if (typeof child === 'object' && child !== null && 'type' in child) visit(child as TSESTree.Node);
        }
      }
    };
    visit(fn.body);
    if (results.length === 0) return 'unknown';
    return results.reduce((a, b) => (a === b ? a : both(a, b)));
  };

  /**
   * What a stored value says about the member path `path` under it (`[]` for
   * the value itself). Read by shape, outermost first:
   *
   * - `new BatchedMesh()` / `new InstancedMesh()`;
   * - `value as BatchedMesh`: the cast speaks for a value the file cannot
   *   read, never over one that is an `InstancedMesh`;
   * - `a ? b : c`, `a ?? b`, `a || b`: both outcomes must agree;
   * - an object literal, per property;
   * - `useRef(value)`, `useRef<BatchedMesh>()`, `createRef()` for `.current`;
   *   `useMemo(() => value)`, `useState(() => value)` for the value;
   * - a hook or factory named for the class (`BATCHED_HOOK`, `BATCHED_FACTORY`),
   *   as the outermost call only.
   *
   * Anything else is unknown. With `strict` off, a holder the check cannot
   * read (`const state = load()`, asked about `state.mesh`) is `silent`
   * instead: a plain write to `state.mesh` decides. A `silent` side of
   * `a ?? b` is an outcome like any other, so `cached ?? { mesh: ... }` is
   * unknown.
   */
  function valueAt(node: TSESTree.Node | null | undefined, path: readonly string[], strict: boolean): Evidence {
    const opaque: Evidence = path.length > 0 && !strict ? 'silent' : 'unknown';
    if (node == null) return 'empty';
    switch (node.type) {
      case AST_NODE_TYPES.TSNonNullExpression:
      case AST_NODE_TYPES.ChainExpression:
        return valueAt(node.expression, path, strict);
      case AST_NODE_TYPES.TSAsExpression:
      case AST_NODE_TYPES.TSTypeAssertion:
      case AST_NODE_TYPES.TSSatisfiesExpression: {
        const inner = valueAt(node.expression, path, strict);
        if (inner === 'instanced') return inner;
        return path.length === 0 && isBatchedType(node.typeAnnotation) ? 'batched' : inner;
      }
      case AST_NODE_TYPES.Literal:
      case AST_NODE_TYPES.Identifier:
        return isNullish(node) ? 'empty' : opaque;
      case AST_NODE_TYPES.NewExpression: {
        if (path.length > 0) return opaque;
        const name = calleeName(node.callee);
        return name === 'BatchedMesh' ? 'batched' : name === 'InstancedMesh' ? 'instanced' : 'unknown';
      }
      case AST_NODE_TYPES.ConditionalExpression:
        return both(valueAt(node.consequent, path, strict), valueAt(node.alternate, path, strict));
      case AST_NODE_TYPES.LogicalExpression: {
        if (node.operator === '&&') return opaque;
        const left = valueAt(node.left, path, strict);
        const right = valueAt(node.right, path, strict);
        return left === 'empty' ? right : both(left, right);
      }
      case AST_NODE_TYPES.ObjectExpression: {
        const [first, ...rest] = path;
        if (first === undefined) return 'unknown';
        let found: Evidence | null = null;
        for (const property of node.properties) {
          // A spread or a computed key can fill any property: nothing is known.
          if (property.type !== AST_NODE_TYPES.Property || property.computed) return 'unknown';
          const name =
            property.key.type === AST_NODE_TYPES.Identifier
              ? property.key.name
              : property.key.type === AST_NODE_TYPES.Literal
                ? String(property.key.value)
                : null;
          if (name === first) found = valueAt(property.value, rest, true);
        }
        return found ?? 'unknown';
      }
      case AST_NODE_TYPES.CallExpression:
        return callAt(node, path, strict);
      default:
        return opaque;
    }
  }

  /** `valueAt` for a call: the ref and value hooks, and calls named for the class. */
  function callAt(node: TSESTree.CallExpression, path: readonly string[], strict: boolean): Evidence {
    const opaque: Evidence = path.length > 0 && !strict ? 'silent' : 'unknown';
    const name = calleeName(node.callee) ?? '';
    const typeArgs = node.typeArguments?.params ?? [];
    const typeArg = typeArgs.length === 1 ? typeArgs[0] : undefined;
    const first = node.arguments[0];
    const argument = first === undefined || first.type === AST_NODE_TYPES.SpreadElement ? null : first;
    const stored = (rest: readonly string[]): Evidence => {
      if (argument === null) return first === undefined ? 'empty' : 'unknown';
      return isFunctionNode(argument) && VALUE_HOOKS.has(name)
        ? returnedAt(argument, rest, strict)
        : valueAt(argument, rest, strict);
    };
    /** The hook's own type argument, when it settles the value at `rest`. */
    const typed = (rest: readonly string[]): Evidence | null => {
      if (typeArg === undefined) return null;
      if (namesInstanced(typeArg)) return 'instanced';
      if (rest.length > 0 || !isBatchedType(typeArg)) return null;
      return stored(rest) === 'instanced' ? 'instanced' : 'batched';
    };

    if (REF_HOOKS.has(name)) {
      if (path[0] !== 'current') return 'unknown';
      const rest = path.slice(1);
      return typed(rest) ?? stored(rest);
    }
    if (VALUE_HOOKS.has(name)) return typed(path) ?? stored(path);
    if (BATCHED_HOOK.test(name) || BATCHED_FACTORY.test(name)) {
      const holdsRef = name.endsWith('Ref');
      const asked = holdsRef ? path.length === 1 && path[0] === 'current' : path.length === 0;
      return asked ? 'batched' : 'unknown';
    }
    return opaque;
  }

  /** What `target = value` (or a write with no readable value) stores at `path` under `target`. */
  const writtenAt = (
    write: TSESTree.AssignmentExpression | 'other',
    path: readonly string[],
  ): Evidence => {
    if (write === 'other' || !STORING_OPERATORS.has(write.operator)) return 'unknown';
    return valueAt(write.right, path, true);
  };

  /**
   * Reads the member chain that starts at `start` (an identifier or `this`)
   * against `key`: a write to the chain itself, a write to a shorter chain
   * that holds it, and a holder that escapes.
   */
  const readChain = (start: TSESTree.Node, key: string, all: Evidence[]): void => {
    for (let current = start; ; ) {
      const here = chainKey(current);
      if (here === null) return;
      const isTarget = here === key;
      if (!isTarget && !key.startsWith(`${here}.`)) return;
      const rest = isTarget ? [] : key.slice(here.length + 1).split('.');
      const write = writeOf(current);
      if (write !== null) {
        all.push(writtenAt(write, rest));
        if (write !== 'other' && write.operator !== '=') all.push('kept');
      }
      if (isTarget) return;
      if (holderEscapes(current)) all.push('unknown');
      const { parent, child } = logicalParent(current);
      if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== child) return;
      // `meshes[key] = ...`, `delete this[key]`: a computed key can be any member of the holder.
      if (parent.computed && parent.property.type !== AST_NODE_TYPES.Literal && writeOf(parent) !== null) {
        all.push('unknown');
      }
      current = parent;
    }
  };

  /** Folds the sources into one answer; null when none of them says anything. */
  const decide = (all: readonly Evidence[], typed: boolean): boolean | null => {
    if (all.includes('instanced')) return false;
    if (typed) return true;
    if (all.includes('unknown')) return false;
    // `state.mesh ??= ...` on a holder that may already hold something there.
    if (all.includes('silent') && all.includes('kept')) return false;
    return all.includes('batched') ? true : null;
  };

  /** The class a name in an `extends` clause resolves to in this file, or null. */
  const superClassBody = (body: TSESTree.ClassBody): TSESTree.ClassBody | null => {
    const parent = body.parent.superClass;
    if (parent == null || parent.type !== AST_NODE_TYPES.Identifier) return null;
    const definition = resolveVariable(sourceCode, parent)?.defs[0]?.node;
    if (definition === undefined) return null;
    if (definition.type === AST_NODE_TYPES.ClassDeclaration) return definition.body;
    if (definition.type === AST_NODE_TYPES.VariableDeclarator && definition.init !== null) {
      return definition.init.type === AST_NODE_TYPES.ClassExpression ? definition.init.body : null;
    }
    return null;
  };

  /** What one class says about `this.<field>...`: its declaration and its own writes. */
  const classSays = (body: TSESTree.ClassBody, key: string): boolean | null => {
    const [field = '', ...rest] = key.slice('this.'.length).split('.');
    const all: Evidence[] = [];
    let typed = false;
    for (const member of body.body) {
      if (member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor') {
        // `constructor(private mesh: BatchedMesh)`: a parameter property is a field declaration.
        for (const param of member.value.params) {
          if (param.type !== AST_NODE_TYPES.TSParameterProperty) continue;
          const target = param.parameter.type === AST_NODE_TYPES.AssignmentPattern ? param.parameter.left : param.parameter;
          if (target.type !== AST_NODE_TYPES.Identifier || target.name !== field) continue;
          if (isTypedBatched(target.typeAnnotation, rest)) typed = true;
          else if (rest.length === 0) all.push('unknown');
        }
        continue;
      }
      if (member.type !== AST_NODE_TYPES.PropertyDefinition || member.computed || member.static) continue;
      const name =
        member.key.type === AST_NODE_TYPES.PrivateIdentifier
          ? `#${member.key.name}`
          : member.key.type === AST_NODE_TYPES.Identifier
            ? member.key.name
            : null;
      if (name !== field) continue;
      if (isTypedBatched(member.typeAnnotation, rest)) typed = true;
      all.push(valueAt(member.value, rest, false));
    }
    forEachDescendant(body, keys, (node) => {
      if (node.type !== AST_NODE_TYPES.ThisExpression || nearestClassBody(node) !== body) return;
      readChain(node, key, all);
    });
    return decide(all, typed);
  };

  const fieldIsBatched = (object: TSESTree.Node, key: string): boolean => {
    const isPrivate = key.startsWith('this.#');
    const seen = new Set<TSESTree.ClassBody>();
    for (
      let body = nearestClassBody(object);
      body !== null && !seen.has(body);
      body = isPrivate ? null : superClassBody(body)
    ) {
      seen.add(body);
      const says = classSays(body, key);
      if (says !== null) return says;
    }
    return false;
  };

  /** What a variable's declaration says about `path`, and whether it is typed as a `BatchedMesh` there. */
  const declarationSays = (
    variable: TSESLint.Scope.Variable,
    path: readonly string[],
  ): { evidence: Evidence; typed: boolean } => {
    const untold: Evidence = path.length === 0 ? 'unknown' : 'silent';
    const definition = variable.defs[0];
    if (definition === undefined) return { evidence: untold, typed: false };
    if (definition.type === 'Parameter') {
      const name = definition.name;
      const typed = name.type === AST_NODE_TYPES.Identifier && isTypedBatched(name.typeAnnotation, path);
      return { evidence: untold, typed };
    }
    const declarator = definition.node;
    if (declarator.type !== AST_NODE_TYPES.VariableDeclarator) return { evidence: untold, typed: false };
    const loop = declarator.parent.parent;
    if (loop.type === AST_NODE_TYPES.ForOfStatement || loop.type === AST_NODE_TYPES.ForInStatement) {
      return { evidence: 'unknown', typed: false };
    }
    const id = declarator.id;
    if (id.type === AST_NODE_TYPES.Identifier) {
      return {
        evidence: valueAt(declarator.init, path, false),
        typed: isTypedBatched(id.typeAnnotation, path),
      };
    }
    // `const [mesh] = useState(() => new BatchedMesh())`: the first element is the state. A setter
    // that is used anywhere can store anything, so the state is then unknown.
    const init = declarator.init;
    if (
      id.type === AST_NODE_TYPES.ArrayPattern &&
      id.elements[0] === definition.name &&
      init?.type === AST_NODE_TYPES.CallExpression &&
      calleeName(init.callee) === 'useState'
    ) {
      const setter = id.elements[1];
      const setterIsUnused =
        setter == null ||
        (setter.type === AST_NODE_TYPES.Identifier &&
          resolveVariable(sourceCode, setter)?.references.every((reference) => reference.init === true) === true);
      return { evidence: setterIsUnused ? valueAt(init, path, false) : 'unknown', typed: false };
    }
    // Any other destructuring: the value comes out of something the check does not read.
    return { evidence: 'unknown', typed: false };
  };

  const variableIsBatched = (object: TSESTree.Node, key: string): boolean => {
    const root = rootIdentifier(object);
    if (root === null) return false;
    const variable = resolveVariable(sourceCode, root);
    if (variable === null) return false;
    const path = key.split('.').slice(1);
    const { evidence, typed } = declarationSays(variable, path);
    const all: Evidence[] = [evidence];
    for (const reference of variable.references) {
      // The declaration's own initialiser is read above.
      if (reference.init === true) continue;
      const identifier = reference.identifier;
      // A write the chain walk cannot see from the identifier: `[mesh] = pool`, `for (mesh of ...)`, `mesh++`.
      if (reference.isWrite() && writeOf(identifier) === null) all.push('unknown');
      readChain(identifier, key, all);
    }
    return decide(all, typed) === true;
  };

  return (object) => {
    const key = chainKey(object);
    if (key === null) return false;
    return key.startsWith('this.') ? fieldIsBatched(object, key) : variableIsBatched(object, key);
  };
}
