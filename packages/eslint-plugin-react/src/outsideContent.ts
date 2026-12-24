import { calleePath, unwrapTypeWrappers, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/*
 * Which elements render something that was passed in from outside: a parameter
 * of the component (or `this.props`), or a value taken from one. Elements made
 * elsewhere keep their identity between renders, so React can skip them. The
 * component is a function around a provider: the parameter of any other function,
 * a local helper, is not an input of it. A list callback is never a component:
 * its first parameter comes from outside when the list it walks holds `children`.
 *
 * The sites are read once the whole file has been seen, since a provider can
 * follow the JSX it renders. Each site marks the elements around it once, and each variable is resolved
 * once, so the whole file stays linear.
 */

const ELEMENT_HELPERS = /(?:^|\.)(?:cloneElement|Children\.(?:map|only|toArray))$/u;
const CHILDREN_LISTS = /(?:^|\.)Children\.(?:map|toArray)$/u;
const CHILDREN_WALKS = /(?:^|\.)Children\.(?:map|forEach)$/u;
const ARRAY_WALKS: ReadonlySet<string> = new Set(['map', 'flatMap']);
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  ...ARRAY_WALKS,
  'filter',
  'slice',
  'concat',
  'reverse',
  'sort',
  'toReversed',
  'toSorted',
]);

/** The name of the method a call reads, when it is written as one. */
function methodName(callee: TSESTree.Node): string {
  return callee.type === AST_NODE_TYPES.MemberExpression && callee.property.type === AST_NODE_TYPES.Identifier
    ? callee.property.name
    : '';
}

export interface OutsideContent {
  /** Visitors that collect the sites. */
  readonly listeners: TSESLint.RuleListener;
  /** Call from `Program:exit` on. True when `element` or an element under it renders outside content. */
  renders(element: TSESTree.Node): boolean;
}

export function outsideContentChecker(
  sourceCode: Readonly<TSESLint.SourceCode>,
  isProvider: (name: TSESTree.JSXTagNameExpression) => boolean,
): OutsideContent {
  const marked = new Set<TSESTree.Node>();
  const variables = new Map<TSESLint.Scope.Variable, boolean>();
  const lists = new Map<TSESLint.Scope.Variable, boolean>();
  const aroundProvider = new Set<TSESTree.Node>();
  /** The collected sites, in source order. */
  const sites: (() => void)[] = [];

  function mark(node: TSESTree.Node, into: Set<TSESTree.Node> = marked): void {
    // `Program.parent` is `null` at runtime, whatever the type says.
    let current: TSESTree.Node | null | undefined = node;
    while (current != null && !into.has(current)) {
      into.add(current);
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

  /** For a list callback, whether its list holds outside elements. `undefined` for any other function. */
  function walked(fn: TSESTree.Node): (() => boolean) | undefined {
    const call = fn.parent;
    if (call?.type !== AST_NODE_TYPES.CallExpression) return undefined;
    const [first, second] = call.arguments;
    const callee = call.callee;
    if (second === fn && CHILDREN_WALKS.test(calleePath(callee) ?? '')) return () => passes(first!);
    return first === fn && ARRAY_WALKS.has(methodName(callee))
      ? () => isElementList((callee as TSESTree.MemberExpression).object)
      : undefined;
  }

  function isComponentInput(fn: TSESTree.Node): boolean {
    return walked(fn) === undefined && aroundProvider.has(fn) && !isWrittenInJsx(fn);
  }

  function isOutsideParameter(fn: TSESTree.Node, name: TSESTree.Node): boolean {
    const list = walked(fn);
    if (list === undefined) return isComponentInput(fn);
    return (fn as TSESTree.FunctionExpression).params[0] === name && list();
  }

  /**
   * True when `node` is a list of the elements that came from outside:
   * `children`, or what `Children` or an array method made of it. A list of data
   * that was passed in is not one.
   */
  function isElementList(node: TSESTree.Node): boolean {
    const expression = unwrapTypeWrappers(node as TSESTree.Expression);
    switch (expression.type) {
      case AST_NODE_TYPES.Identifier: {
        const variable = variableOf(expression, sourceCode);
        if (variable === null) return false;
        if (expression.name === 'children') return isOutsideVariable(variable);
        let list = lists.get(variable);
        if (list === undefined) {
          lists.set(variable, false);
          list = variable.references.some(
            (ref) => ref.writeExpr != null && isElementList(ref.writeExpr as TSESTree.Node),
          );
          lists.set(variable, list);
        }
        return list;
      }
      case AST_NODE_TYPES.MemberExpression:
        return methodName(expression) === 'children' && isPropsObject(expression.object);
      case AST_NODE_TYPES.ChainExpression:
        return isElementList(expression.expression);
      case AST_NODE_TYPES.CallExpression: {
        const callee = expression.callee;
        if (CHILDREN_LISTS.test(calleePath(callee) ?? '')) {
          return expression.arguments[0] !== undefined && passes(expression.arguments[0]);
        }
        return KEEPS_ELEMENTS.has(methodName(callee)) && isElementList((callee as TSESTree.MemberExpression).object);
      }
      default:
        return false;
    }
  }

  function isOutsideVariable(variable: TSESLint.Scope.Variable): boolean {
    let outside = variables.get(variable);
    if (outside === undefined) {
      variables.set(variable, false);
      const def = variable.defs[0];
      outside =
        def?.type === 'Parameter'
          ? isOutsideParameter(def.node as TSESTree.Node, def.name)
          : def?.type === 'FunctionName'
            ? // A local render function: the walk has marked it when it renders outside content.
              marked.has(def.node as TSESTree.Node)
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
    return (
      def?.type === 'Parameter' &&
      isComponentInput(def.node as TSESTree.Node) &&
      (def.node as TSESTree.FunctionExpression).params.includes(def.name as TSESTree.Identifier)
    );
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
        return (
          callee.type === AST_NODE_TYPES.MemberExpression &&
          (isPropsObject(callee.object) || isElementList(expression))
        );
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

  const collectChild = (node: TSESTree.JSXExpressionContainer | TSESTree.JSXSpreadChild): void => {
    sites.push(() => checkChild(node));
  };
  let read = false;

  return {
    listeners: {
      JSXElement(node: TSESTree.JSXElement): void {
        if (isProvider(node.openingElement.name)) mark(node, aroundProvider);
      },
      JSXExpressionContainer: collectChild,
      JSXSpreadChild: collectChild,
      JSXSpreadAttribute(node: TSESTree.JSXSpreadAttribute): void {
        sites.push(() => {
          const { name } = node.parent as TSESTree.JSXOpeningElement;
          const isHost = name.type === AST_NODE_TYPES.JSXIdentifier && /^[a-z]/u.test(name.name);
          // A spread onto the provider itself hands it the `children` of whatever is spread.
          if (isHost || (isProvider(name) && passes(node.argument))) {
            mark(node);
          }
        });
      },
    },
    renders: (element) => {
      if (!read) {
        read = true;
        for (const site of sites) site();
      }
      return marked.has(element);
    },
  };
}
