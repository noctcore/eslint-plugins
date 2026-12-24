import { isFunctionNode, variableOf, walkSome } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { classOfThis, lastName, nameOf } from './configured-values';
import { outermost, peel } from './raw-values';
import { requestSourceOf, type TaintOptions } from './request-taint';
import { hostExpressions, type UrlTrust } from './url-origin';
import { decoratorsOf } from './utils';
import { ELEMENT_CALLBACKS, handlerRole, importedBinding, isRegisteredHandler, patternPath } from './value-flow';

/*
 * Whether data of the incoming request visibly reaches a value, or the part of a URL that picks its host. The flow
 * inside a function is `./request-taint`; a parameter is followed one call back, to the calls in this file.
 */

type Variable = TSESLint.Scope.Variable;

/** Objects that hold the request next to the server's own things (Koa, Hono, SvelteKit, h3, Lambda). */
const CONTEXT_NAME = /^(?:ctx|context|c|event)$/u;
/** What of such an object the sender wrote. */
const REQUEST_FIELD =
  /^(?:req|request|node|input|query|querystring|search|searchParams|params|(?:rawB|b)ody|headers?|cookies|url|originalUrl|nextUrl|href|host|hostname|path|(?:multiValueQ|q)ueryStringParameters|pathParameters|rawPath|rawQueryString)$/u;
/** Names only a request has, so a parameter taken apart into one needs no known function around it (Next, Lambda). */
const REQUEST_ONLY = /^(?:searchParams|nextUrl|(?:multiValueQ|q)ueryStringParameters|pathParameters)$/u;
const INPUT_DECORATOR = /^(?:Body|Query|Param|Headers|Cookies|Req|Request)$/u;
/** Functions SvelteKit calls with `{ url }` of the request, next to the `actions` a page exports. */
const ROUTE_FUNCTION = /^(?:load|default|fallback|GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/u;

/** The name a function or an object is declared or stored under, or the node itself. */
function nameNode(node: TSESTree.Node): TSESTree.Node {
  const { parent } = outermost(node);
  return parent?.type === AST_NODE_TYPES.VariableDeclarator ? parent.id : parent != null && 'key' in parent ? (parent.key as TSESTree.Node) : node;
}

/** The parameter a binding is (part of), with its function and the node that names the function. */
function parameterOf(variable: Variable | null) {
  const def = variable?.defs[0];
  if (def?.type !== 'Parameter') {
    return null;
  }
  const fn = def.node as TSESTree.FunctionLike;
  const index = fn.params.findIndex(({ range }) => range[0] <= def.name.range[0] && range[1] >= def.name.range[1]);
  // `const send = function post(url) {}` is called as `send`.
  const name = nameNode(fn);
  return { fn, index, name: name === fn ? (fn.id ?? fn) : name, param: fn.params[index] };
}

/** Whether request data reaches a value used at `sink`, and whether it reaches the part of a URL that picks the host. */
export type RequestReach = Record<'reaches' | 'picksHost', (node: TSESTree.Node, sink: TSESTree.Node, before?: string) => boolean>;

export function requestReach(trust: UrlTrust, sourceCode: Readonly<TSESLint.SourceCode>): RequestReach {
  // `https.get('https://...', (res) => ...)` sends a request and registers no route.
  const isHandler = (fn: TSESTree.FunctionLike): boolean =>
    isFunctionNode(fn) && isRegisteredHandler(fn, sourceCode) && !/^https?\.(?:get|request)\b|^[\w.]+\(\s*['"`]\w+:\/\//u.test(sourceCode.getText(fn.parent));

  const holdsRequest = (node: TSESTree.Identifier, key: string | null | undefined): boolean => {
    const variable = variableOf(node, sourceCode);
    const from = parameterOf(variable);
    const caller = from?.fn.parent;
    // An element of a list is no request, whatever it is called.
    if (caller?.type === AST_NODE_TYPES.CallExpression && ELEMENT_CALLBACKS.has(lastName(caller))) {
      return false;
    }
    const context = CONTEXT_NAME.test(node.name);
    if (!context && (node.name === 'req' || node.name === 'request' || handlerRole(node, sourceCode) === 'request')) {
      return variable?.defs[0]?.node.parent?.parent?.type !== AST_NODE_TYPES.ForOfStatement;
    }
    return from !== null && REQUEST_FIELD.test(key ?? '') && (context || (from.index === 0 && isHandler(from.fn)));
  };

  /** Bindings that are request data where they are declared: `const { query } = ctx`, `@Body() dto`, `({ url }) => ...`. */
  const isInput = (variable: Variable): boolean => {
    const def = variable.defs[0];
    const from = parameterOf(variable);
    if (from === null) {
      const init = def?.type === 'Variable' && def.node.init != null ? peel(def.node.init) : null;
      return init?.type === AST_NODE_TYPES.Identifier && holdsRequest(init, patternPath((def!.node as TSESTree.VariableDeclarator).id, def!.name as TSESTree.Identifier)?.[0]);
    }
    const holder = from.name.parent?.parent;
    const action = holder?.type === AST_NODE_TYPES.ObjectExpression && nameNode(holder);
    const isRoute = ROUTE_FUNCTION.test(lastName(from.name)) || (action && lastName(action) === 'actions' && action.parent?.parent?.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration);
    const decorated = decoratorsOf(from.param!).some(({ expression }) => {
      const callee = expression.type === AST_NODE_TYPES.CallExpression ? expression.callee : expression;
      const binding = callee.type === AST_NODE_TYPES.Identifier ? importedBinding(callee, sourceCode) : null;
      return INPUT_DECORATOR.test(binding?.imported ?? lastName(callee));
    });
    const key = (from.index === 0 && patternPath(from.param!, def!.name as TSESTree.Identifier)?.[0]) || '';
    return decorated || REQUEST_ONLY.test(key) || (REQUEST_FIELD.test(key) && (isRoute || isHandler(from.fn)));
  };

  /** The calls of the file, as `<start of the name>` of the function, `receiver.name` or, on `this`, `<start of the class>.name`. */
  const calls = new Map<string, TSESTree.CallExpression[]>();
  /** The names the file declares with a type, by that type. */
  const typed = new Map<string, Set<string>>();
  /** Whether a call under a key passes request data at an index. Many classes may share one key. */
  const passed = new Map<string, boolean>();
  /** True when a call in this file passes request data as this parameter or what it is taken from, by itself and not in an object. */
  const isHanded = (variable: Variable): boolean => {
    const from = parameterOf(variable);
    if (from === null) {
      return false;
    }
    if (passed.size === 0) {
      walkSome(sourceCode.ast, sourceCode.visitorKeys, (node) => {
        if (node.type === AST_NODE_TYPES.CallExpression) {
          const callee = peel(node.callee);
          const receiver = callee.type === AST_NODE_TYPES.MemberExpression ? peel(callee.object) : null;
          const on = receiver?.type === AST_NODE_TYPES.ThisExpression ? classOfThis(node)?.range[0] : receiver && lastName(receiver);
          const named = callee.type === AST_NODE_TYPES.Identifier ? (variableOf(callee, sourceCode)?.defs ?? []) : [];
          for (const key of receiver === null ? named.map((def) => String(def.name.range[0])) : [`${on}.${lastName(callee)}`]) {
            calls.set(key, calls.get(key) ?? []).get(key)!.push(node);
          }
        } else if (node.type === AST_NODE_TYPES.TSTypeReference && node.parent.type === AST_NODE_TYPES.TSTypeAnnotation) {
          const [holder, type] = [node.parent.parent, sourceCode.getText(node.typeName)];
          typed.set(type, (typed.get(type) ?? new Set()).add(lastName('key' in holder ? (holder.key as TSESTree.Node) : holder)));
        }
        return false;
      });
    }
    const body = from.fn.parent?.parent;
    const receivers = body?.type === AST_NODE_TYPES.ClassBody ? [body.range[0], ...(typed.get(String(body.parent.id?.name)) ?? [])] : null;
    // Inside itself a function expression is also called by its own name.
    const keys = receivers?.map((receiver) => `${receiver}.${lastName(from.name)}`) ?? [from.name, from.fn.id ?? from.name].map(({ range }) => String(range[0]));
    return keys.some((key) => {
      const at = `${key}/${from.index}`;
      // The parameter may be a whole URL, or stand in the middle of a host.
      const passes = ({ arguments: args }: TSESTree.CallExpression): boolean =>
        args
          .slice(from.index, from.param!.type === AST_NODE_TYPES.RestElement ? undefined : from.index + 1)
          .some((arg) => arg.type !== AST_NODE_TYPES.ObjectExpression && ['', 'https://x'].some((before) => direct.picksHost(arg, arg, before)));
      return passed.set(at, passed.get(at) ?? calls.get(key)?.some(passes) === true).get(at)!;
    });
  };

  const reachWith = (isSource: (variable: Variable) => boolean): RequestReach => {
    const known = new Map<Variable, boolean>();
    const options: TaintOptions = {
      requestObjects: new Set(),
      readsRequest: (node) => {
        const { parent } = outermost(node);
        if (parent?.type === AST_NODE_TYPES.MemberExpression && peel(parent.object) === node) {
          return holdsRequest(node, nameOf(parent.property, parent.computed));
        }
        // Handed whole to a function, a context counts as the request it holds: `getOrigin(event)`.
        return (!CONTEXT_NAME.test(node.name) || parent?.type === AST_NODE_TYPES.CallExpression) && holdsRequest(node, 'request');
      },
      context: 'path',
      sanitizers: trust.sanitizerCallees,
      sourceVariables: {
        has: (variable) => known.set(variable, known.get(variable) ?? isSource(variable)).get(variable)!,
      },
    };
    const reaches = (node: TSESTree.Node | TSESTree.Node[], sink: TSESTree.Node): boolean =>
      requestSourceOf(node, sink, options, sourceCode) !== null;
    const picksHost = (node: TSESTree.Node, sink: TSESTree.Node, before = ''): boolean =>
      reaches(node, sink) && reaches(hostExpressions(node, before, trust, sourceCode), sink);
    return { reaches, picksHost };
  };

  const direct = reachWith(isInput);
  return reachWith((variable) => isInput(variable) || isHanded(variable));
}
