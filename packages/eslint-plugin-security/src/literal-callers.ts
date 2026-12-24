import { AST_NODE_TYPES, findVariable, type TSESLint, type TSESTree } from '@noctcore/eslint-utils';

import { statementAt } from './reaching-writes';
import { withMayShadow } from './utils';
import { evalReaches, isReachableElsewhere, localFunction, readsArguments } from './value-flow';

/*
 * The texts a helper's parameter can hold when every call passes fixed text
 * (`has('docker'); has('git');`). That holds only while no other caller can
 * exist, so any use of the helper's name but a direct call ends the reading.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;

/** Reads an expression as fixed text; null when some part is known only at run time. */
type FixedText = (node: TSESTree.Node) => string | null;

/** The longest text read from a call: a command that repeats the parameter holds it that many times. */
const MAX_TEXT = 256;

/** In sloppy code a function declared in a block is also a `var` outside it, whose calls are not references here. */
const HELPER_SCOPES: ReadonlySet<string> = new Set(['global', 'module', 'function']);

/** The binding of a helper that only this file can call: a function declaration, or a `const` holding an unnamed function. */
function privateHelper(fn: TSESTree.Node, sourceCode: SourceCode): Variable | null {
  const declared = fn.type === AST_NODE_TYPES.FunctionDeclaration;
  const holder = fn.parent?.type === AST_NODE_TYPES.VariableDeclarator ? fn.parent.id : null;
  // A function expression with a name can call itself or hand itself on.
  const unnamed = fn.type !== AST_NODE_TYPES.FunctionExpression || fn.id === null;
  const name = declared ? fn.id : unnamed ? holder : null;
  const helper =
    name?.type === AST_NODE_TYPES.Identifier && localFunction(name, sourceCode) === fn
      ? findVariable(sourceCode.getScope(name), name)
      : null;
  return helper !== null &&
    HELPER_SCOPES.has(helper.scope.type) &&
    fn.parent?.type.startsWith('Export') === false &&
    !isReachableElsewhere(helper) &&
    !evalReaches(helper)
    ? helper
    : null;
}

/**
 * The text of `name` in `name = 'docker'; has(name);`. The call (or its
 * `await`) is the statement right after the assignment and evaluates only
 * literals before the argument, so nothing runs between the write and the read.
 */
function justAssignedText(
  call: TSESTree.CallExpression,
  position: number,
  sourceCode: SourceCode,
  fixedText: FixedText,
): string | null {
  const argument = call.arguments[position];
  const statement = call.parent.type === AST_NODE_TYPES.AwaitExpression ? call.parent.parent : call.parent;
  const block = statement.parent;
  if (
    argument?.type !== AST_NODE_TYPES.Identifier ||
    call.arguments.slice(0, position).some((earlier) => earlier.type !== AST_NODE_TYPES.Literal) ||
    statement.type !== AST_NODE_TYPES.ExpressionStatement ||
    (block?.type !== AST_NODE_TYPES.BlockStatement && block?.type !== AST_NODE_TYPES.Program)
  ) {
    return null;
  }
  const before = block.body[statementAt(block.body, statement.range[0]) - 1];
  const write = before?.type === AST_NODE_TYPES.ExpressionStatement ? before.expression : null;
  const variable = findVariable(sourceCode.getScope(argument), argument);
  return write?.type === AST_NODE_TYPES.AssignmentExpression &&
    write.operator === '=' &&
    write.left.type === AST_NODE_TYPES.Identifier &&
    write.left.name === argument.name &&
    variable !== null &&
    variable.defs.length > 0 &&
    !withMayShadow(argument, variable)
    ? fixedText(write.right)
    : null;
}

function readCallerTexts(
  parameter: Variable,
  sourceCode: SourceCode,
  fixedText: FixedText,
  most: number,
): readonly string[] | null {
  const def = parameter.defs[0];
  if (
    parameter.defs.length !== 1 ||
    def?.type !== 'Parameter' ||
    // TypeScript's `this` parameter takes no argument and shifts the others.
    def.node.params.some((param) => param.type === AST_NODE_TYPES.Identifier && param.name === 'this') ||
    parameter.references.some((reference) => reference.isWrite()) ||
    readsArguments(def.node, sourceCode)
  ) {
    return null;
  }
  // A default, a pattern or a rest element is not the parameter itself.
  const position = def.node.params.findIndex((param) => param === def.name);
  const helper = position === -1 ? null : privateHelper(def.node, sourceCode);
  const texts = new Set<string>();
  for (const { identifier, init } of helper?.references ?? []) {
    if (init === true) {
      continue;
    }
    const call = identifier.parent;
    const direct = call?.type === AST_NODE_TYPES.CallExpression && call.callee === identifier;
    const passed = direct ? call.arguments.slice(0, position + 1) : [];
    const argument = passed[position];
    if (!direct || argument === undefined || passed.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
      return null;
    }
    const text = fixedText(argument) ?? justAssignedText(call, position, sourceCode, fixedText);
    if (text === null || text.length > MAX_TEXT || texts.size >= most) {
      return null;
    }
    texts.add(text);
  }
  return texts.size > 0 ? [...texts] : null;
}

const CALLER_TEXTS = new WeakMap<Variable, readonly string[] | null>();

/** Every text `node` can hold when it reads such a parameter (see the header), up to `most` texts; else null. */
export function literalCallerTexts(
  node: TSESTree.Node,
  sourceCode: SourceCode,
  fixedText: FixedText,
  most: number,
): readonly string[] | null {
  const variable = node.type === AST_NODE_TYPES.Identifier ? findVariable(sourceCode.getScope(node), node) : null;
  if (variable === null || withMayShadow(node, variable)) {
    return null;
  }
  let texts = CALLER_TEXTS.get(variable);
  if (texts === undefined) {
    texts = readCallerTexts(variable, sourceCode, fixedText, most);
    CALLER_TEXTS.set(variable, texts);
  }
  return texts;
}
