import { enclosingFunction, walkSome } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { outermost, peel } from './raw-values';
import { isWriteTarget } from './url-origin';
import { decoratorsOf, readShadowedByWith } from './utils';
import { importedBinding, isGlobal, requiredModule } from './value-flow';

/*
 * Values fixed outside any request: imports, `process.env`, the page's own address and class fields that only
 * their constructor fills. Writes are matched by name over the whole file, and none is ever proven safe.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

/**
 * Names of the members a file writes. `[]` and `this[]` stand for a write that hides the name (`x[key] = y`,
 * `Object.assign(this, x)`), and `<start of the class>.<name>` for a field filled by its initializer or constructor.
 */
const WRITES = new WeakMap<TSESTree.Program, ReadonlySet<string>>();
/** The fields of a `URL` that move its host. */
const URL_FIELDS: readonly string[] = ['href', 'protocol', 'host', 'hostname', 'port'];
const PAGE_OBJECTS: readonly string[] = ['window', 'document', 'self', 'globalThis'];
/** Under such a name a field or an import may hold the request. */
const REQUEST_NAME = /\b(?:req|request|ctx|context|event)\b/iu;
/** Calls that fill their first argument, whatever `Object` is called. `location.assign(url)` goes to a page. */
const COPIES_INTO = /^(?!location\.).*\.(?:assign|definePropert(?:y|ies))$|^Reflect\.set$/u;

/** The name a member is read, written or declared under, or null for one computed at run time. */
export function nameOf(key: TSESTree.Node, computed = false): string | null {
  if (key.type === AST_NODE_TYPES.Identifier) {
    return computed ? null : key.name;
  }
  if (key.type === AST_NODE_TYPES.TemplateLiteral && key.expressions.length === 0) {
    return key.quasis[0]?.value.cooked ?? null;
  }
  return key.type === AST_NODE_TYPES.PrivateIdentifier ? `#${key.name}` : key.type === AST_NODE_TYPES.Literal ? String(key.value) : null;
}

/** The last name of `a.b`, `b`, `b(...)` or `new b()`. */
export function lastName(raw: TSESTree.Node): string {
  const node = peel(raw);
  if (node.type === AST_NODE_TYPES.CallExpression || node.type === AST_NODE_TYPES.NewExpression) {
    return lastName(node.callee);
  }
  return (node.type === AST_NODE_TYPES.MemberExpression ? nameOf(node.property, node.computed) : nameOf(node)) ?? '';
}

/** The body of the class a `this` belongs to, or null outside a class. */
export function classOfThis(node: TSESTree.Node): TSESTree.ClassBody | null {
  // `parent` is null above the program, and missing with some parsers.
  for (let child = node, parent = node.parent; parent != null; child = parent, parent = parent.parent) {
    if (parent.type === AST_NODE_TYPES.ClassBody) {
      return parent;
    }
    const method = parent.type === AST_NODE_TYPES.MethodDefinition;
    if (child.type === AST_NODE_TYPES.FunctionDeclaration || (child.type === AST_NODE_TYPES.FunctionExpression && !method)) {
      return null;
    }
  }
  return null;
}

function fileWrites(sourceCode: SourceCode): ReadonlySet<string> {
  const known = WRITES.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const names = new Set<string>();
  const unnamed = (holder: TSESTree.Node): string => (peel(holder).type === AST_NODE_TYPES.ThisExpression ? 'this[]' : '[]');
  walkSome(sourceCode.ast, sourceCode.visitorKeys, (node) => {
    if (node.type === AST_NODE_TYPES.MemberExpression) {
      const target = outermost(node);
      const { parent } = target;
      if (parent !== undefined && isWriteTarget(target, parent) && !isPageLocation(node.object, sourceCode)) {
        const name = nameOf(node.property, node.computed) ?? unnamed(node.object);
        const method = node.object.type === AST_NODE_TYPES.ThisExpression ? enclosingFunction(node)?.parent : undefined;
        const settled =
          method?.type === AST_NODE_TYPES.MethodDefinition &&
          method.kind === 'constructor' &&
          parent.type === AST_NODE_TYPES.AssignmentExpression &&
          name !== 'this[]' &&
          !REQUEST_NAME.test(sourceCode.getText(parent.right));
        names.add(settled ? `${method.parent.range[0]}.${name}` : name);
      }
    } else if (node.type === AST_NODE_TYPES.CallExpression) {
      const [target] = node.arguments;
      const callee = peel(node.callee);
      const called = `${callee.type === AST_NODE_TYPES.MemberExpression ? lastName(callee.object) : ''}.${lastName(callee)}`;
      if (target !== undefined && target.type !== AST_NODE_TYPES.ObjectExpression && COPIES_INTO.test(called)) {
        names.add(unnamed(target));
      }
    } else if (node.type === AST_NODE_TYPES.TSParameterProperty) {
      const { parameter } = node;
      const name = nameOf(parameter.type === AST_NODE_TYPES.AssignmentPattern ? parameter.left : parameter);
      names.add(`${classOfThis(node)?.range[0]}.${name}`);
    } else if (node.type === AST_NODE_TYPES.PropertyDefinition && decoratorsOf(node).length === 0) {
      if (node.value != null) {
        names.add(`${node.parent.range[0]}.${nameOf(node.key, node.computed)}`);
      }
    } else if (node.parent?.type === AST_NODE_TYPES.ClassBody && 'key' in node && !('kind' in node && node.kind === 'method')) {
      // An accessor, or a field a decorator may fill.
      names.add(String(nameOf(node.key)));
    }
    return false;
  });
  WRITES.set(sourceCode.ast, names);
  return names;
}

function isPageLocation(raw: TSESTree.Node, sourceCode: SourceCode): boolean {
  const node = peel(raw);
  return node.type === AST_NODE_TYPES.MemberExpression
    ? nameOf(node.property) === 'location' && PAGE_OBJECTS.some((name) => isGlobal(node.object, name, sourceCode))
    : isGlobal(node, 'location', sourceCode);
}

/** True when the file writes a field that moves the host of a URL object, or one it does not name. */
export function movesUrlHost(sourceCode: SourceCode): boolean {
  const names = fileWrites(sourceCode);
  return ['[]', ...URL_FIELDS].some((name) => names.has(name));
}

/** True for a value fixed outside any request (see the top of this file). */
export function isConfiguredValue(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  const keys: (string | null)[] = [];
  let root = peel(node);
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    keys.push(nameOf(root.property, root.computed));
    root = peel(root.object);
    if (isPageLocation(root, sourceCode)) {
      // Its path and query may hold a sender's text.
      return keys.length === 1 && ['origin', ...URL_FIELDS].includes(String(keys[0]));
    }
  }
  const names = fileWrites(sourceCode);
  // An element of a list may be pushed: `this.urls[0]`.
  if (keys.some((key) => key === null || /^\d+$/u.test(key) || names.has(key) || REQUEST_NAME.test(key))) {
    return false;
  }
  const first = keys.at(-1);
  switch (root.type) {
    case AST_NODE_TYPES.ThisExpression:
      // React fills `this.state` through `setState`.
      return first !== 'state' && !names.has('this[]') && !movesUrlHost(sourceCode) && names.has(`${classOfThis(root)?.range[0]}.${first}`);
    case AST_NODE_TYPES.MetaProperty:
      return first === 'env';
    case AST_NODE_TYPES.Identifier:
      return (
        (first === 'env' && isGlobal(root, 'process', sourceCode)) ||
        (!REQUEST_NAME.test(root.name) && importedBinding(root, sourceCode) !== null && !readShadowedByWith(root, sourceCode))
      );
    default:
      return requiredModule(root, sourceCode) !== null;
  }
}
