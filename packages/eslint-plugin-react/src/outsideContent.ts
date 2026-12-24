import { calleePath, unwrapTypeWrappers, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/*
 * Which elements render something that was passed in from outside: a parameter
 * of the component (or `this.props`), or a value taken from one. Elements made
 * elsewhere keep their identity between renders, so React can skip them.
 *
 * Each site marks the elements around it once, and each variable is resolved
 * once, so the whole file stays linear.
 */

const ELEMENT_HELPERS = /(?:^|\.)(?:cloneElement|Children\.(?:map|only|toArray))$/u;

export interface OutsideContent {
  /** Visitors that collect the sites. */
  readonly listeners: TSESLint.RuleListener;
  /** True, from `Program:exit` on, when `element` or an element under it renders outside content. */
  renders(element: TSESTree.Node): boolean;
}

export function outsideContentChecker(
  sourceCode: Readonly<TSESLint.SourceCode>,
  isProvider: (name: TSESTree.JSXTagNameExpression) => boolean,
): OutsideContent {
  const marked = new Set<TSESTree.Node>();
  const variables = new Map<TSESLint.Scope.Variable, boolean>();

  function mark(node: TSESTree.Node): void {
    // `Program.parent` is `null` at runtime, whatever the type says.
    let current: TSESTree.Node | null | undefined = node;
    while (current != null && !marked.has(current)) {
      marked.add(current);
      current = current.parent;
    }
  }

  /** A callback written inside JSX gets its arguments in this render, not from outside. */
  function isWrittenInJsx(fn: TSESTree.Node): boolean {
    let current: TSESTree.Node | null | undefined = fn.parent;
    while (current != null) {
      if (current.type === AST_NODE_TYPES.JSXExpressionContainer) return true;
      current = current.parent;
    }
    return false;
  }

  function isOutsideVariable(variable: TSESLint.Scope.Variable): boolean {
    let outside = variables.get(variable);
    if (outside === undefined) {
      variables.set(variable, false);
      const def = variable.defs[0];
      outside =
        def?.type === 'Parameter'
          ? !isWrittenInJsx(def.node as TSESTree.Node)
          : def?.type === 'Variable' &&
            variable.references.some((ref) => ref.writeExpr != null && passes(ref.writeExpr as TSESTree.Node));
      variables.set(variable, outside);
    }
    return outside;
  }

  /** `props` in `(props) => ...`, or `this.props`: what a render function prop is called on. */
  function isPropsObject(node: TSESTree.Node): boolean {
    if (node.type === AST_NODE_TYPES.MemberExpression) {
      return node.object.type === AST_NODE_TYPES.ThisExpression && passes(node);
    }
    if (node.type !== AST_NODE_TYPES.Identifier) return false;
    const def = variableOf(node, sourceCode)?.defs[0];
    return def?.type === 'Parameter' && (def.node as TSESTree.FunctionExpression).params.includes(def.name as TSESTree.Identifier);
  }

  /** True when the value of `node` may be an element that came from outside. */
  function passes(node: TSESTree.Node): boolean {
    // JSX held in a variable or a memo: the walk has marked it where it renders outside content.
    if (marked.has(node)) return true;
    const expression = unwrapTypeWrappers(node as TSESTree.Expression);
    switch (expression.type) {
      case AST_NODE_TYPES.Identifier: {
        const variable = variableOf(expression, sourceCode);
        return variable !== null && isOutsideVariable(variable);
      }
      case AST_NODE_TYPES.MemberExpression:
        return expression.object.type === AST_NODE_TYPES.ThisExpression
          ? expression.property.type === AST_NODE_TYPES.Identifier && expression.property.name === 'props'
          : passes(expression.object);
      case AST_NODE_TYPES.ChainExpression:
        return passes(expression.expression);
      case AST_NODE_TYPES.LogicalExpression:
        return passes(expression.right) || (expression.operator !== '&&' && passes(expression.left));
      case AST_NODE_TYPES.ConditionalExpression:
        return passes(expression.consequent) || passes(expression.alternate);
      case AST_NODE_TYPES.ArrayExpression:
        return expression.elements.some((element) => element != null && passes(element));
      case AST_NODE_TYPES.SpreadElement:
        return passes(expression.argument);
      case AST_NODE_TYPES.CallExpression: {
        const callee = expression.callee;
        if (ELEMENT_HELPERS.test(calleePath(callee) ?? '')) {
          return expression.arguments[0] !== undefined && passes(expression.arguments[0]);
        }
        if (callee.type === AST_NODE_TYPES.Identifier) return passes(callee);
        return callee.type === AST_NODE_TYPES.MemberExpression && isPropsObject(callee.object);
      }
      default:
        return false;
    }
  }

  const checkChild = (node: TSESTree.JSXExpressionContainer | TSESTree.JSXSpreadChild): void => {
    const parent = node.parent;
    const isChild =
      parent.type === AST_NODE_TYPES.JSXElement ||
      parent.type === AST_NODE_TYPES.JSXFragment ||
      (parent.type === AST_NODE_TYPES.JSXAttribute && parent.name.name === 'children');
    if (isChild && node.expression.type !== AST_NODE_TYPES.JSXEmptyExpression && passes(node.expression)) {
      mark(node);
    }
  };

  return {
    listeners: {
      JSXExpressionContainer: checkChild,
      JSXSpreadChild: checkChild,
      JSXSpreadAttribute(node: TSESTree.JSXSpreadAttribute): void {
        const { name } = node.parent as TSESTree.JSXOpeningElement;
        const isHost = name.type === AST_NODE_TYPES.JSXIdentifier && /^[a-z]/u.test(name.name);
        // A spread onto the provider itself hands it the `children` of whatever is spread.
        if (isHost || (isProvider(name) && passes(node.argument))) {
          mark(node);
        }
      },
    },
    renders: (element) => marked.has(element),
  };
}
