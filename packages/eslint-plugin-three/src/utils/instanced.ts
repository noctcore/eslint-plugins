import {
  AST_NODE_TYPES,
  forEachDescendant,
  type TSESLint,
  type TSESTree,
} from '@noctcore/eslint-utils';

import { chainKey, logicalParent, rootIdentifier, unwrap } from './ast';

/*
 * `InstancedMesh` and `BatchedMesh` both have `setMatrixAt()`, and only the
 * first needs anything from the caller afterwards. The helpers here decide
 * which of the two a receiver is, from what the file says about the same
 * variable or the same class field. Anything they cannot prove stays "not a
 * BatchedMesh", so the rules that use them keep their report.
 */

/** True for a file that names `InstancedMesh` (an import, a type, a `new`) or R3F's `<instancedMesh>`. */
export const NAMES_INSTANCED_MESH = /\bInstancedMesh\b|<instancedMesh\b/u;

/** A receiver whose own name says it is a batch (`batchedMesh`, `this.batch`). */
export const BATCHED_NAME = /batch/iu;

type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

/**
 * What one declaration or write says about the value it stores:
 *
 * - `batched`: it names `BatchedMesh` and never `InstancedMesh`;
 * - `instanced`: it names `InstancedMesh`, alone or next to `BatchedMesh`
 *   (`flag ? new BatchedMesh() : new InstancedMesh()`);
 * - `empty`: nothing is stored yet (`null`, `undefined`, no initialiser);
 * - `unknown`: a value the file says nothing about (`pool.pop()`).
 */
type Evidence = 'batched' | 'instanced' | 'empty' | 'unknown';

/** The nearest class body around `node`, or null. */
export function nearestClassBody(node: TSESTree.Node): TSESTree.ClassBody | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (current.type === AST_NODE_TYPES.ClassBody) return current;
  }
  return null;
}

/** The variable an identifier resolves to through scope, or null for a global or an undeclared name. */
export function resolveVariable(
  sourceCode: Readonly<TSESLint.SourceCode>,
  identifier: TSESTree.Identifier,
): TSESLint.Scope.Variable | null {
  for (
    let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(identifier);
    scope !== null;
    scope = scope.upper
  ) {
    const variable = scope.set.get(identifier.name);
    if (variable !== undefined) return variable;
  }
  return null;
}

/** True when `node` is the name a call goes by: `f` in `f()`, `m` in `x.m()`. */
function isCalleeName(node: TSESTree.Identifier): boolean {
  const parent = node.parent;
  if (parent.type === AST_NODE_TYPES.CallExpression) return parent.callee === node;
  return (
    parent.type === AST_NODE_TYPES.MemberExpression &&
    parent.property === node &&
    parent.parent.type === AST_NODE_TYPES.CallExpression &&
    parent.parent.callee === parent
  );
}

/** Assignments whose right side is the value stored (when one is stored at all). */
const STORING_OPERATORS = new Set(['=', '??=', '||=']);

function isEmptyValue(node: TSESTree.Node | null | undefined): boolean {
  if (node == null) return true;
  const inner = unwrap(node);
  return (
    (inner.type === AST_NODE_TYPES.Literal && inner.value === null) ||
    (inner.type === AST_NODE_TYPES.Identifier && inner.name === 'undefined')
  );
}

/** Folds what several declarations and writes say into one answer; null when none says anything. */
function combine(all: readonly Evidence[]): Evidence | null {
  if (all.includes('instanced')) return 'instanced';
  if (all.includes('unknown')) return 'unknown';
  if (all.includes('batched')) return 'batched';
  return null;
}

/**
 * Builds the check the instanced-mesh rules share: true when the receiver of a
 * `setMatrixAt()` call is known to be a `BatchedMesh`.
 *
 * The receiver is resolved, never matched by text. For `x`, `x.current` or
 * `x.a.b` the root `x` is found through scope, and only that variable counts:
 * its declaration (type annotation and initialiser) and every write to the same
 * chain. For `this.x` and `this.#x` only the same class counts: its field
 * declaration and its own `this.x = ...` writes, then, for a public field the
 * class says nothing about, the classes it extends in the same file.
 *
 * Every source must agree. One that names `InstancedMesh`, or stores a value
 * the file says nothing about, makes the receiver unknown, which is not a
 * `BatchedMesh`. Names are read as identifiers (`BatchedMesh`,
 * `THREE.BatchedMesh`, `useRef<BatchedMesh>()`, `useBatchedMeshRef()`), so a
 * string or a comment that mentions the class proves nothing.
 */
export function createBatchedMeshCheck(context: RuleContext): (object: TSESTree.Node) => boolean {
  const sourceCode = context.sourceCode;
  const keys = sourceCode.visitorKeys;

  /** What the identifiers under `nodes` name, or null when they name neither class. */
  const named = (nodes: readonly (TSESTree.Node | null | undefined)[]): 'batched' | 'instanced' | null => {
    let batched = false;
    let instanced = false;
    const read = (node: TSESTree.Node): void => {
      if (node.type !== AST_NODE_TYPES.Identifier) return;
      if (node.name.includes('InstancedMesh')) instanced = true;
      else if (node.name === 'BatchedMesh') batched = true;
      // A hook or factory named after the class: `useBatchedMeshRef()`.
      else if (node.name.includes('BatchedMesh') && isCalleeName(node)) batched = true;
    };
    for (const node of nodes) {
      if (node != null) forEachDescendant(node, keys, read);
    }
    return instanced ? 'instanced' : batched ? 'batched' : null;
  };

  /** What a stored value says, with an optional type annotation beside it. */
  const evidence = (
    value: TSESTree.Node | null | undefined,
    annotation?: TSESTree.Node | null,
  ): Evidence => named([annotation, value]) ?? (isEmptyValue(value) ? 'empty' : 'unknown');

  /**
   * What an initialiser says about the member path `path` of the variable it
   * fills. An object literal is read per property (`{ a: new BatchedMesh(), b:
   * new InstancedMesh() }` answers `a` and `b` apart); anything else answers
   * for every path, and only when it names one of the two classes.
   */
  const initialiserEvidence = (
    init: TSESTree.Node | null | undefined,
    path: readonly string[],
  ): Evidence | null => {
    if (init == null) return null;
    const inner = unwrap(init);
    const [first, ...rest] = path;
    if (inner.type !== AST_NODE_TYPES.ObjectExpression || first === undefined) return named([init]);
    let found: Evidence | null = null;
    for (const property of inner.properties) {
      // A spread or a computed key can fill any property: nothing is known.
      if (property.type !== AST_NODE_TYPES.Property || property.computed) return 'unknown';
      const name =
        property.key.type === AST_NODE_TYPES.Identifier
          ? property.key.name
          : property.key.type === AST_NODE_TYPES.Literal
            ? String(property.key.value)
            : null;
      if (name !== first) continue;
      found = rest.length === 0 ? evidence(property.value) : (initialiserEvidence(property.value, rest) ?? 'unknown');
    }
    return found ?? 'unknown';
  };

  /** What `left = right` says, when `left` reads as `key`. */
  const writeEvidence = (node: TSESTree.Node, key: string): Evidence | null => {
    const { parent, child } = logicalParent(node);
    if (parent.type !== AST_NODE_TYPES.AssignmentExpression || parent.left !== child) return null;
    if (chainKey(node) !== key) return null;
    return STORING_OPERATORS.has(parent.operator) ? evidence(parent.right) : 'unknown';
  };

  /** The class a name in an `extends` clause resolves to in this file, or null. */
  const superClassBody = (body: TSESTree.ClassBody): TSESTree.ClassBody | null => {
    const parent = body.parent.superClass;
    if (parent == null) return null;
    const name = unwrap(parent);
    if (name.type !== AST_NODE_TYPES.Identifier) return null;
    const definition = resolveVariable(sourceCode, name)?.defs[0]?.node;
    if (definition === undefined) return null;
    if (definition.type === AST_NODE_TYPES.ClassDeclaration) return definition.body;
    if (definition.type === AST_NODE_TYPES.VariableDeclarator && definition.init !== null) {
      const init = unwrap(definition.init);
      return init.type === AST_NODE_TYPES.ClassExpression ? init.body : null;
    }
    return null;
  };

  /** What one class says about `this.<field>`: its field declaration and its own writes. */
  const classEvidence = (body: TSESTree.ClassBody, key: string): Evidence | null => {
    const field = key.slice('this.'.length);
    const all: Evidence[] = [];
    for (const member of body.body) {
      if (member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor') {
        // `constructor(private mesh: BatchedMesh)`: a parameter property is a field declaration.
        for (const param of member.value.params) {
          if (param.type !== AST_NODE_TYPES.TSParameterProperty) continue;
          const target = param.parameter.type === AST_NODE_TYPES.AssignmentPattern ? param.parameter.left : param.parameter;
          if (target.type !== AST_NODE_TYPES.Identifier || target.name !== field) continue;
          all.push(named([target.typeAnnotation]) ?? 'unknown');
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
      if (name === field) all.push(evidence(member.value, member.typeAnnotation));
    }
    forEachDescendant(body, keys, (node) => {
      if (node.type !== AST_NODE_TYPES.MemberExpression || nearestClassBody(node) !== body) return;
      const write = writeEvidence(node, key);
      if (write !== null) all.push(write);
    });
    return combine(all);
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
      const found = classEvidence(body, key);
      if (found !== null) return found === 'batched';
    }
    return false;
  };

  const variableIsBatched = (object: TSESTree.Node, key: string): boolean => {
    const root = rootIdentifier(object);
    if (root === null) return false;
    const variable = resolveVariable(sourceCode, root);
    if (variable === null) return false;
    const path = key.split('.').slice(1);
    const all: Evidence[] = [];

    const definition = variable.defs[0];
    const declarator = definition?.node.type === AST_NODE_TYPES.VariableDeclarator ? definition.node : null;
    if (declarator !== null) {
      const fromType = named([declarator.id.typeAnnotation]);
      if (path.length === 0) {
        // The variable is the mesh: its declaration has to say so, or say nothing yet.
        all.push(fromType ?? evidence(declarator.init));
      } else {
        // The variable holds the mesh (`ref.current`, `meshes.a`): its
        // declaration counts when it names a class or spells out that path.
        const found = fromType ?? initialiserEvidence(declarator.init, path);
        if (found !== null) all.push(found);
      }
    } else if (definition?.type === 'Parameter' && definition.name.type === AST_NODE_TYPES.Identifier) {
      // `(mesh: BatchedMesh) => ...`: a typed parameter says what it is.
      const fromType = named([definition.name.typeAnnotation]);
      if (fromType !== null) all.push(fromType);
      else if (path.length === 0) all.push('unknown');
    } else if (path.length === 0) {
      all.push('unknown');
    }
    for (const reference of variable.references) {
      const write = writeEvidence(chainReading(reference.identifier, key), key);
      if (write !== null) all.push(write);
    }
    return combine(all) === 'batched';
  };

  /** The member chain above `identifier` that reads as `key`, or `identifier` when none does. */
  const chainReading = (identifier: TSESTree.Node, key: string): TSESTree.Node => {
    let current = identifier;
    for (;;) {
      if (chainKey(current) === key) return current;
      const { parent, child } = logicalParent(current);
      if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== child) return identifier;
      current = parent;
    }
  };

  return (object) => {
    const key = chainKey(object);
    if (key === null) return false;
    return key.startsWith('this.') ? fieldIsBatched(object, key) : variableIsBatched(object, key);
  };
}
