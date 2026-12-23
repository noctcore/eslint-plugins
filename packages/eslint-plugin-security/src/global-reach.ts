import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { closesRuntimeKey, memberKey } from './utils';

/*
 * What a file can do to the globals it runs with: whether it can reach one
 * without naming it, and whether it leaves `Promise` as it is. Imports only
 * `./utils`, so both the value walk and the rules can read it.
 */

/** Names that hold the global object, run text as code or load a module by a runtime name. */
const GLOBAL_REACH: readonly string[] = ['globalThis', 'global', 'window', 'self', 'eval', 'Function', 'createRequire'];

/** True for a `this` that can be the global object: outside every function, or in a plain function. */
function isLooseThis(node: TSESTree.Node): boolean {
  for (let current: TSESTree.Node | null | undefined = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.PropertyDefinition ||
      current.type === AST_NODE_TYPES.AccessorProperty ||
      current.type === AST_NODE_TYPES.StaticBlock
    ) {
      return false;
    }
    if (current.type === AST_NODE_TYPES.FunctionDeclaration) {
      return true;
    }
    if (current.type === AST_NODE_TYPES.FunctionExpression) {
      const owner = current.parent;
      // A method of a class or an object literal is called on that object.
      return !(
        owner.type === AST_NODE_TYPES.MethodDefinition ||
        (owner.type === AST_NODE_TYPES.Property && (owner.method || owner.kind !== 'init'))
      );
    }
  }
  return true;
}

/** The uses of a global name the file does not declare. */
export function globalReferences(name: string, sourceCode: Readonly<TSESLint.SourceCode>): TSESLint.Scope.Reference[] {
  const globalScope = sourceCode.scopeManager?.globalScope;
  return [
    ...(globalScope?.through ?? []).filter((reference) => reference.identifier.name === name),
    ...(globalScope?.set.get(name)?.references ?? []),
  ];
}

/** Members a class, an object literal or a type declares by a key, which reads nothing. */
const DECLARED_MEMBERS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.MethodDefinition,
  AST_NODE_TYPES.PropertyDefinition,
  AST_NODE_TYPES.AccessorProperty,
  AST_NODE_TYPES.TSAbstractMethodDefinition,
  AST_NODE_TYPES.TSAbstractPropertyDefinition,
  AST_NODE_TYPES.TSAbstractAccessorProperty,
  AST_NODE_TYPES.TSPropertySignature,
  AST_NODE_TYPES.TSMethodSignature,
]);

/**
 * True when a `constructor` name or string reads that member of a value:
 * anywhere but as the key a class member, an object literal entry or a type
 * declares (`constructor() {}`, `{ constructor: x }`). A member read
 * (`value.constructor`, `value['constructor']`), a destructuring key
 * (`const { constructor: C } = value`), an argument
 * (`Reflect.get(value, 'constructor')`) and a bare name read through `with`
 * all count.
 */
function readsConstructor(key: TSESTree.Node | null): boolean {
  const parent = key?.parent;
  if (key == null || parent === undefined) {
    return true;
  }
  if (parent.type === AST_NODE_TYPES.Property && parent.key === key) {
    return parent.parent.type !== AST_NODE_TYPES.ObjectExpression;
  }
  if (parent.type === AST_NODE_TYPES.TSQualifiedName) {
    return false;
  }
  return !(DECLARED_MEMBERS.has(parent.type) && 'key' in parent && parent.key === key);
}

const reachChecked = new WeakMap<object, boolean>();

/**
 * True when the file can reach a global without naming it, so a name built
 * from split text would do: it names the global object (`globalThis`,
 * `global`, `window`, `self`, a `this` outside every function or in a plain
 * function, the `constructor` member of any value), runs text as code
 * (`eval`, `Function`), or loads a module by a name that is not a string
 * literal (`require(name)`, `import(name)`, `createRequire`, `module` used
 * for anything but `module.exports`).
 */
export function reachesGlobals(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const known = reachChecked.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const result =
    GLOBAL_REACH.some((name) => globalReferences(name, sourceCode).length > 0) ||
    globalReferences('require', sourceCode).some((reference) => {
      const call = reference.identifier.parent;
      const [module] = call?.type === AST_NODE_TYPES.CallExpression ? call.arguments : [];
      return !(
        call?.type === AST_NODE_TYPES.CallExpression &&
        call.callee === reference.identifier &&
        call.arguments.length === 1 &&
        module?.type === AST_NODE_TYPES.Literal &&
        typeof module.value === 'string'
      );
    }) ||
    globalReferences('module', sourceCode).some((reference) => {
      const member = reference.identifier.parent;
      return !(
        member?.type === AST_NODE_TYPES.MemberExpression &&
        member.object === reference.identifier &&
        memberKey(member) === 'exports'
      );
    }) ||
    sourceCode.ast.tokens.some((token) => {
      if (
        (token.type === 'Identifier' && token.value === 'constructor') ||
        (token.type === 'String' && token.value.slice(1, -1) === 'constructor')
      ) {
        // `value.constructor` and `const { constructor: C } = value` read the
        // global that built the value.
        return readsConstructor(sourceCode.getNodeByRangeIndex(token.range[0]));
      }
      if (token.type === 'Template' && token.value.includes('constructor')) {
        return true;
      }
      if (token.type !== 'Keyword' || (token.value !== 'this' && token.value !== 'import')) {
        return false;
      }
      const node = sourceCode.getNodeByRangeIndex(token.range[0]);
      if (node?.type === AST_NODE_TYPES.ThisExpression) {
        return isLooseThis(node);
      }
      return node?.type === AST_NODE_TYPES.ImportExpression && node.source.type !== AST_NODE_TYPES.Literal;
    });
  reachChecked.set(sourceCode.ast, result);
  return result;
}

const promiseChecked = new WeakMap<object, boolean>();

/** Names that lead from a value to the prototype it shares with every promise. */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(['prototype', '__proto__', 'getPrototypeOf', 'setPrototypeOf']);

/**
 * True when the file leaves the global `Promise` as it is: every use of the
 * name calls one of its members by a fixed name (`Promise.resolve(x)`,
 * `Promise.all(list)`), builds one (`new Promise(...)`) or is a type, and the
 * file cannot reach it some other way (see {@link reachesGlobals}). A write
 * (`Promise.resolve = f`, `Promise.prototype.then = f`), a member handed on
 * (`patch(Promise.prototype)`), an alias (`const P = Promise`), the name as a
 * key (`globalThis.Promise = Fake`) or as text is not that, and neither is a
 * file that names a way to a prototype at all (`prototype`, `__proto__`,
 * `getPrototypeOf`, `setPrototypeOf`): a promise's own prototype holds `then`.
 * A key the file does not spell can be any of these, so a member read by a
 * runtime key (`value[k]`, `value['__pro' + 'to__']`), a destructuring key
 * computed at run time (`const { [k]: p } = value`) and any use of `Reflect`
 * (`Reflect.get(value, k)`) fail the check too.
 */
export function promiseUntouched(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const known = promiseChecked.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const read = new Set<number>();
  for (const reference of globalReferences('Promise', sourceCode)) {
    const use = reference.identifier.parent;
    // `Promise.resolve(x)`: a member read by a fixed name and called right
    // there. A member read any other way (`Promise.prototype.then = f`,
    // `patch(Promise.resolve)`) may be written or handed on.
    const member =
      use?.type === AST_NODE_TYPES.MemberExpression &&
      use.object === reference.identifier &&
      !use.computed &&
      use.parent.type === AST_NODE_TYPES.CallExpression &&
      use.parent.callee === use;
    const built = use?.type === AST_NODE_TYPES.NewExpression && use.callee === reference.identifier;
    const typed = use?.type === AST_NODE_TYPES.TSTypeReference;
    if (member || built || typed) {
      read.add(reference.identifier.range[0]);
    }
  }
  const result =
    !reachesGlobals(sourceCode) &&
    sourceCode.ast.tokens.every((token) => {
      if (token.type === 'Identifier') {
        return (
          !PROTOTYPE_NAMES.has(token.value) &&
          token.value !== 'Reflect' &&
          (token.value !== 'Promise' || read.has(token.range[0]))
        );
      }
      if (closesRuntimeKey(token, sourceCode)) {
        return false;
      }
      return (
        (token.type !== 'String' && token.type !== 'Template') ||
        !['Promise', 'Reflect', ...PROTOTYPE_NAMES].some((name) => token.value.includes(name))
      );
    });
  promiseChecked.set(sourceCode.ast, result);
  return result;
}
