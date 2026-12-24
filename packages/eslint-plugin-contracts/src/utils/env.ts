import { isFunctionNode, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

// Windows reads its variable names without regard to case (`Path`, `LocalAppData`).
const WINDOWS_VARIABLES = [
  ...['PATH', 'TEMP', 'TMP', 'USERNAME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA'],
  ...['LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'ProgramFiles(x86)', 'SYSTEMROOT', 'WINDIR', 'COMSPEC'],
];
const ANY_CASE: ReadonlySet<string> = new Set(WINDOWS_VARIABLES.map((name) => name.toUpperCase()));

/** Variables an operating system sets for every process. `NODE_ENV` is an app's own and is never one. */
export const DEFAULT_SYSTEM_VARIABLES: readonly string[] = [
  ...['HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'TMPDIR', 'XDG_*'],
  ...WINDOWS_VARIABLES,
];

export function systemVariableMatcher(listed: readonly string[]): (name: string) => boolean {
  const exact = new Set<string>();
  const anyCase = new Set<string>();
  const prefixes: string[] = [];
  for (const entry of listed) {
    if (entry.endsWith('*')) {
      prefixes.push(entry.slice(0, -1));
    } else if (ANY_CASE.has(entry.toUpperCase())) {
      anyCase.add(entry.toUpperCase());
    } else {
      exact.add(entry);
    }
  }
  return (name) =>
    name !== 'NODE_ENV' &&
    (exact.has(name) || anyCase.has(name.toUpperCase()) || prefixes.some((prefix) => name.startsWith(prefix)));
}

/** The name a member property or pattern key spells out, or null when it is computed at runtime. */
function keyName(key: TSESTree.Node, computed: boolean): string | null {
  if (!computed && key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  if (key.type === AST_NODE_TYPES.Literal) {
    return typeof key.value === 'string' ? key.value : null;
  }
  if (key.type === AST_NODE_TYPES.TemplateLiteral && key.expressions.length === 0) {
    return key.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

const CASTS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSSatisfiesExpression,
]);

/** Operators that only shape an `if` test around the value they hold. */
const TEST_PARTS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.UnaryExpression,
  AST_NODE_TYPES.BinaryExpression,
  AST_NODE_TYPES.LogicalExpression,
  AST_NODE_TYPES.ChainExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSAsExpression,
]);

/**
 * Which reads of an environment object are not configuration reads, for one file.
 * Every answer about a statement or a parameter is kept, so a file that repeats a
 * shape is walked once.
 */
export function envUses(
  isSystem: (name: string) => boolean,
  isEnv: (node: TSESTree.MemberExpression) => boolean,
  sourceCode: Readonly<TSESLint.SourceCode>,
) {
  const deleted = new WeakMap<TSESTree.Node, ReadonlySet<string>>();
  const testsOf = new WeakMap<TSESTree.Node, TSESTree.IfStatement | null>();
  const params = new WeakMap<TSESTree.Node, boolean>();
  const callees = new WeakMap<TSESLint.Scope.Variable, TSESTree.FunctionLike | null>();

  /** The keys a statement deletes, itself or through nested blocks and `if`s. */
  function deletedKeys(statement: TSESTree.Statement): ReadonlySet<string> {
    const known = deleted.get(statement);
    if (known !== undefined) {
      return known;
    }
    const keys = new Set<string>();
    const add = (child: TSESTree.Statement): void => {
      for (const key of deletedKeys(child)) keys.add(key);
    };
    if (statement.type === AST_NODE_TYPES.BlockStatement) {
      statement.body.forEach(add);
    } else if (statement.type === AST_NODE_TYPES.IfStatement) {
      add(statement.consequent);
      if (statement.alternate) add(statement.alternate);
    } else if (
      statement.type === AST_NODE_TYPES.ExpressionStatement &&
      statement.expression.type === AST_NODE_TYPES.UnaryExpression &&
      statement.expression.operator === 'delete'
    ) {
      const target = statement.expression.argument;
      if (
        target.type === AST_NODE_TYPES.MemberExpression &&
        target.object.type === AST_NODE_TYPES.MemberExpression &&
        isEnv(target.object)
      ) {
        const key = keyName(target.property, target.computed);
        if (key !== null) keys.add(key);
      }
    }
    deleted.set(statement, keys);
    return keys;
  }

  /** The `if` whose test this node is part of. */
  function testedBy(node: TSESTree.Node): TSESTree.IfStatement | null {
    const { parent } = node;
    if (parent === undefined) {
      return null;
    }
    if (parent.type === AST_NODE_TYPES.IfStatement) {
      return parent.test === node ? parent : null;
    }
    if (!TEST_PARTS.has(parent.type)) {
      return null;
    }
    let found = testsOf.get(parent);
    if (found === undefined) {
      found = testedBy(parent);
      testsOf.set(parent, found);
    }
    return found;
  }

  function patternTakesOnlySystem(pattern: TSESTree.Node): boolean {
    return (
      pattern.type === AST_NODE_TYPES.ObjectPattern &&
      pattern.properties.every((entry) => {
        if (entry.type !== AST_NODE_TYPES.Property) return false;
        const key = keyName(entry.key, entry.computed);
        return key !== null && isSystem(key);
      })
    );
  }

  /** True when this use of the object reads system variables by name, where it stands. */
  function readsByName(node: TSESTree.Expression): boolean {
    const { parent } = node;
    switch (parent.type) {
      case AST_NODE_TYPES.MemberExpression: {
        const key = parent.object === node ? keyName(parent.property, parent.computed) : null;
        return key !== null && isSystem(key);
      }
      case AST_NODE_TYPES.VariableDeclarator:
        return parent.init === node && patternTakesOnlySystem(parent.id);
      case AST_NODE_TYPES.AssignmentExpression:
        // The assignment evaluates to the whole object, so its value must go nowhere.
        return (
          parent.right === node &&
          parent.parent.type === AST_NODE_TYPES.ExpressionStatement &&
          patternTakesOnlySystem(parent.left)
        );
      case AST_NODE_TYPES.TSAsExpression:
      case AST_NODE_TYPES.TSNonNullExpression:
      case AST_NODE_TYPES.TSSatisfiesExpression:
        return readsByName(parent);
      default:
        return false;
    }
  }

  /** True when every read of this parameter's binding, inside its function, is a system variable. */
  function bindingTakesOnlySystem(fn: TSESTree.Node, binding: TSESTree.Node): boolean {
    if (binding.type !== AST_NODE_TYPES.Identifier) {
      return patternTakesOnlySystem(binding);
    }
    const variable = sourceCode.getDeclaredVariables(fn).find((candidate) => candidate.name === binding.name);
    return (
      variable?.defs.length === 1 &&
      variable.references.every(
        // `init` is the default value the parameter is given.
        (reference) =>
          reference.init === true ||
          (reference.isReadOnly() && readsByName(reference.identifier as TSESTree.Identifier)),
      )
    );
  }

  /** True when the function can only read system variables of what this parameter receives. */
  function paramTakesOnlySystem(fn: TSESTree.Node, param: TSESTree.Parameter): boolean {
    let only = params.get(param);
    if (only === undefined) {
      only =
        // `arguments` reads any parameter without naming it.
        !sourceCode.getScope(fn).set.get('arguments')?.references.length &&
        bindingTakesOnlySystem(fn, param.type === AST_NODE_TYPES.AssignmentPattern ? param.left : param);
      params.set(param, only);
    }
    return only;
  }

  /** The function a name always calls: a `const`, or a declaration that is not assigned again. */
  function declaredFunction(variable: TSESLint.Scope.Variable): TSESTree.FunctionLike | null {
    let fn = callees.get(variable);
    if (fn === undefined) {
      const def = variable.defs.length === 1 ? variable.defs[0] : undefined;
      let node: TSESTree.Node | null | undefined;
      if (def?.type === 'FunctionName' && !variable.references.some((reference) => reference.isWrite())) {
        node = def.node as TSESTree.Node;
      } else if (def?.type === 'Variable' && def.parent?.kind === 'const') {
        node = def.node.init;
      }
      fn = node && isFunctionNode(node) ? node : null;
      callees.set(variable, fn);
    }
    return fn;
  }

  /** True when argument `node` goes to a function declared in this file that only reads system variables of it. */
  function receiverTakesOnlySystem(call: TSESTree.CallExpression, node: TSESTree.Expression): boolean {
    const index = call.arguments.indexOf(node);
    if (
      index < 0 ||
      call.callee.type !== AST_NODE_TYPES.Identifier ||
      call.arguments.slice(0, index).some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)
    ) {
      return false;
    }
    const variable = variableOf(call.callee, sourceCode);
    const fn = variable ? declaredFunction(variable) : null;
    if (fn === null) {
      return false;
    }
    // A TypeScript `this` parameter takes no argument, so the positions would not line up.
    const [first] = fn.params;
    if (first?.type === AST_NODE_TYPES.Identifier && first.name === 'this') {
      return false;
    }
    const param = fn.params[index];
    return param !== undefined && paramTakesOnlySystem(fn, param);
  }

  /** The node with the casts around it, which change nothing at runtime. */
  function withCasts(node: TSESTree.Node): TSESTree.Node {
    let current = node;
    while (current.parent && CASTS.has(current.parent.type)) current = current.parent;
    return current;
  }

  /** True when the whole object is the `env` of a call's options, alone or spread into it. */
  function isChildEnvironment(env: TSESTree.Expression): boolean {
    let value = withCasts(env);
    if (value.parent?.type === AST_NODE_TYPES.SpreadElement && value.parent.parent.type === AST_NODE_TYPES.ObjectExpression) {
      value = withCasts(value.parent.parent);
    }
    const property = value.parent;
    if (
      property?.type !== AST_NODE_TYPES.Property ||
      property.value !== value ||
      keyName(property.key, property.computed) !== 'env'
    ) {
      return false;
    }
    const options = withCasts(property.parent);
    const call = options.parent;
    return (
      property.parent.type === AST_NODE_TYPES.ObjectExpression &&
      (call?.type === AST_NODE_TYPES.CallExpression || call?.type === AST_NODE_TYPES.NewExpression) &&
      call.arguments.includes(options as TSESTree.Expression)
    );
  }

  /** True when the object is read by name, or handed to a function of this file that only does that. */
  function takesOnlySystem(node: TSESTree.Expression): boolean {
    const { parent } = node;
    if (parent.type === AST_NODE_TYPES.CallExpression) {
      return receiverTakesOnlySystem(parent, node);
    }
    if (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.right === node) {
      const fn = parent.parent;
      return fn !== undefined && isFunctionNode(fn) && paramTakesOnlySystem(fn, parent);
    }
    return readsByName(node);
  }

  return {
    isChildEnvironment,

    takesOnlySystemVariables: (env: TSESTree.MemberExpression): boolean => takesOnlySystem(env),

    /** A line that keeps the environment itself: a `delete`, a write, or the test before a delete. */
    isUpkeep(env: TSESTree.MemberExpression): boolean {
      const { parent } = env;
      const member = parent.type === AST_NODE_TYPES.MemberExpression && parent.object === env ? parent : null;
      const target = member ?? env;
      const use = target.parent;
      if (use.type === AST_NODE_TYPES.UnaryExpression && use.operator === 'delete') {
        return true;
      }
      if (use.type === AST_NODE_TYPES.AssignmentExpression && use.operator === '=' && use.left === target) {
        return true;
      }
      const key = member === null ? null : keyName(member.property, member.computed);
      if (member === null || key === null) {
        return false;
      }
      const statement = testedBy(member);
      return statement !== null && deletedKeys(statement.consequent).has(key);
    },
  };
}
