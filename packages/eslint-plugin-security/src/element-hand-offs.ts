import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { changeOf, outermost } from './raw-values';
import { onlyReads } from './url-origin';
import {
  constDeclarator,
  importedBinding,
  isGlobal,
  isPatternTarget,
  MAX_FLOW_DEPTH,
  memberKey,
  patternPath,
  peelTypeWrappers,
} from './value-flow';

/*
 * A JSX element is a value that holds the markup object it is rendered with:
 * `el.props.dangerouslySetInnerHTML.__html = raw` changes markup that was safe
 * where it was written. Only an element bound to a variable is read, and only
 * a write through it or a direct hand-off to a call; any other use (returned,
 * rendered, a prop, put in a list or an object) keeps the answer of the markup.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Call = TSESTree.CallExpression | TSESTree.NewExpression;

/** The keys from an element down to its markup string. */
const MARKUP_PATH: readonly string[] = ['props', 'dangerouslySetInnerHTML', '__html'];
const REACT_MODULE = /^(react|react-dom|preact|preact-render-to-string)(\/.*)?$/u;
/** Calls that render an element, or add it to a list, whatever object they are called on. */
const KEEPING_CALLS: ReadonlySet<string> = new Set([
  'render',
  'rerender',
  'hydrate',
  'renderToString',
  'renderToStaticMarkup',
  'push',
  'unshift',
]);
/** React functions whose result is a state setter or a function written in this file. */
const REACT_CALLBACKS: ReadonlySet<string> = new Set(['useState', 'useCallback']);

/** True for a function of React or Preact: imported, or `React.x` / `ReactDOM.x` with no binding of that name. */
function isFromReact(node: TSESTree.Node, sourceCode: SourceCode, depth = 0): boolean {
  let root = peelTypeWrappers(node);
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    root = peelTypeWrappers(root.object);
  }
  if (root.type !== AST_NODE_TYPES.Identifier || depth > MAX_FLOW_DEPTH) {
    return false;
  }
  if (isGlobal(root, 'React', sourceCode) || isGlobal(root, 'ReactDOM', sourceCode)) {
    return true;
  }
  const binding = importedBinding(root, sourceCode);
  if (binding !== null) {
    return REACT_MODULE.test(binding.module);
  }
  // `const { cloneElement } = React`
  const variable = findVariable(sourceCode.getScope(root), root);
  const init = variable === null ? null : constDeclarator(variable)?.init;
  return init != null && isFromReact(init, sourceCode, depth + 1);
}

/** The name a callee is called by: `render` for `root.render`, `useState` for `import { useState as s }`. */
function calledName(callee: TSESTree.Node, sourceCode: SourceCode): string | null {
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    return memberKey(callee);
  }
  return callee.type === AST_NODE_TYPES.Identifier
    ? (importedBinding(callee, sourceCode)?.imported ?? callee.name)
    : null;
}

function isFunctionOrClass(node: TSESTree.Node | null | undefined): boolean {
  return (
    node?.type === AST_NODE_TYPES.FunctionDeclaration ||
    node?.type === AST_NODE_TYPES.FunctionExpression ||
    node?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node?.type === AST_NODE_TYPES.ClassDeclaration ||
    node?.type === AST_NODE_TYPES.ClassExpression
  );
}

/** True for a function or class of this file, which is not followed, and for a state setter. */
function isDeclaredHere(callee: TSESTree.Node, sourceCode: SourceCode): boolean {
  if (callee.type !== AST_NODE_TYPES.Identifier) {
    return isFunctionOrClass(callee);
  }
  const variable = findVariable(sourceCode.getScope(callee), callee);
  return (variable?.defs ?? []).some(({ node }) => {
    if (node.type !== AST_NODE_TYPES.VariableDeclarator || node.init === null) {
      return isFunctionOrClass(node);
    }
    const init = peelTypeWrappers(node.init);
    return init.type === AST_NODE_TYPES.CallExpression
      ? REACT_CALLBACKS.has(calledName(init.callee, sourceCode) ?? '') && isFromReact(init.callee, sourceCode)
      : isFunctionOrClass(init);
  });
}

/** True when `argument` is handed to a call that is not known to leave an element as it is. */
function isUnknownCall(call: Call, argument: TSESTree.Node, sourceCode: SourceCode): boolean {
  const callee = peelTypeWrappers(call.callee);
  // `Object.assign({}, el.props)` copies the props, like a spread.
  const copied =
    callee.type === AST_NODE_TYPES.MemberExpression &&
    isGlobal(callee.object, 'Object', sourceCode) &&
    call.arguments[0] !== argument;
  return !(
    copied ||
    onlyReads(call, { sourceCode }) ||
    (call.type === AST_NODE_TYPES.CallExpression && KEEPING_CALLS.has(calledName(callee, sourceCode) ?? '')) ||
    isFromReact(callee, sourceCode) ||
    isDeclaredHere(callee, sourceCode)
  );
}

interface Held {
  readonly node: TSESTree.Node;
  /** How many keys of {@link MARKUP_PATH} were read to get here. */
  readonly depth: number;
}

/**
 * True when the value `held` (the element, its props or its markup object) is
 * written or handed on where it stands. A `const` it is bound to is added to `next`.
 */
function letsGo(held: Held, next: Held[], sourceCode: SourceCode): boolean {
  let node = outermost(held.node);
  for (let { depth } = held; depth < MARKUP_PATH.length; depth += 1) {
    const change = changeOf(node);
    const { parent } = node;
    if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== node) {
      if (change !== null) {
        return true;
      }
      if (parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.init === node) {
        next.push(...aliasesOf(parent, depth, sourceCode));
      }
      return (
        (parent?.type === AST_NODE_TYPES.CallExpression || parent?.type === AST_NODE_TYPES.NewExpression) &&
        parent.callee !== node &&
        isUnknownCall(parent, node, sourceCode)
      );
    }
    const key = memberKey(parent);
    if (key !== null && key !== MARKUP_PATH[depth]) {
      // Another prop or field: the markup is not under it.
      return false;
    }
    node = outermost(parent);
    if (change !== null || isPatternTarget(node)) {
      return true;
    }
  }
  return false;
}

/** The reads of each `const` a declaration binds the element, its props or its markup object to. */
function aliasesOf(declarator: TSESTree.VariableDeclarator, depth: number, sourceCode: SourceCode): Held[] {
  return sourceCode.getDeclaredVariables(declarator).flatMap((variable) => {
    const name = variable.defs[0]?.name;
    const path = name === undefined ? null : patternPath(declarator.id, name as TSESTree.Identifier);
    const followed =
      constDeclarator(variable) === declarator &&
      path?.every((key, index) => key === MARKUP_PATH[depth + index]) === true;
    return followed ? readsOf(variable, depth + path.length) : [];
  });
}

function readsOf(variable: TSESLint.Scope.Variable, depth: number): Held[] {
  return variable.references.flatMap((reference) =>
    reference.isRead() ? [{ node: reference.identifier, depth }] : [],
  );
}

const HANDED_ON = new WeakMap<TSESTree.Node, boolean>();

/**
 * True when the element that `markup`, a `dangerouslySetInnerHTML` attribute
 * value, is rendered on is kept in a variable and written through it, or
 * handed to a function or constructor that may write it.
 */
export function elementHandedOn(markup: TSESTree.Node, sourceCode: SourceCode): boolean {
  const container = outermost(markup).parent;
  const element = container?.type === AST_NODE_TYPES.JSXExpressionContainer ? container.parent.parent?.parent : null;
  if (element?.type !== AST_NODE_TYPES.JSXElement) {
    return false;
  }
  const declarator = outermost(element).parent;
  if (declarator?.type !== AST_NODE_TYPES.VariableDeclarator || declarator.id.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const cached = HANDED_ON.get(element);
  if (cached !== undefined) {
    return cached;
  }
  const held = sourceCode.getDeclaredVariables(declarator).flatMap((variable) => readsOf(variable, 0));
  let found = false;
  for (let next = held.pop(); next !== undefined && !found; next = held.pop()) {
    found = letsGo(next, held, sourceCode);
  }
  HANDED_ON.set(element, found);
  return found;
}
