import { variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { rootShadowedByWith } from './utils';
import {
  handlerRole,
  importedBinding,
  isConstBinding,
  isGlobal,
  memberKey,
  peelTypeWrappers,
  RESPONSE_NAMES,
  stringPieces,
} from './value-flow';

/*
 * Which calls only read what they are handed, and which methods change the
 * object they are called on. Shared by the trusted-source check of the URL
 * rules (`./url-origin`) and by the walk that looks for changes of a raw
 * request value (`./hand-offs`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

/** Methods that change the array, map or set they are called on. */
export const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
]);

/**
 * Methods whose result is a new string, number or boolean, never an object
 * held under the receiver: what is done with the result cannot change the
 * source. The result of any other method (`at`, `find`, `get`, `values`)
 * may be a nested object, so it is followed like the source itself.
 */
export const DETACHED_RESULT_METHODS: ReadonlySet<string> = new Set([
  'replace',
  'replaceAll',
  'slice',
  'substring',
  'substr',
  'trim',
  'trimStart',
  'trimEnd',
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
  'toString',
  'toFixed',
  'startsWith',
  'endsWith',
  'includes',
  'indexOf',
  'lastIndexOf',
  'padStart',
  'padEnd',
  'charAt',
  'charCodeAt',
  'split',
  'join',
  'match',
  'test',
  'has',
  'normalize',
  'repeat',
]);

/** Global functions that only read their arguments, matched when not shadowed. */
export const READING_FUNCTIONS: ReadonlySet<string> = new Set([
  'String',
  'Number',
  'Boolean',
  'BigInt',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURIComponent',
  'encodeURI',
  'decodeURIComponent',
  'decodeURI',
  'URL',
  'URLSearchParams',
]);

/**
 * Static methods of globals that only read their arguments, matched when not
 * shadowed. `JSON.stringify` counts only without a replacer function, which
 * is handed every value under its argument.
 */
export const READING_METHODS: Readonly<Record<string, ReadonlySet<string> | 'any'>> = {
  Object: new Set(['keys', 'freeze', 'isFrozen', 'getOwnPropertyNames', 'hasOwn']),
  JSON: new Set(['stringify']),
  Array: new Set(['isArray']),
  Number: new Set(['isInteger', 'isFinite', 'isNaN', 'parseInt', 'parseFloat']),
  console: 'any',
  Math: 'any',
};

/** Further global functions and constructors that turn an argument into text or a copy, or send it, and keep nothing. */
const REQUEST_READING_FUNCTIONS: ReadonlySet<string> = new Set([
  'escape',
  'unescape',
  'fetch',
  'structuredClone',
  'Date',
  'Error',
  'TypeError',
  'RangeError',
]);

/** Errors keep their options (`new Error(m, { cause: x })`), so only a value handed over bare is read. */
const ERROR_CONSTRUCTORS: ReadonlySet<string> = new Set(['Error', 'TypeError', 'RangeError']);

/** Further static methods of globals that only read their arguments. */
const REQUEST_READING_METHODS: Readonly<Record<string, ReadonlySet<string>>> = {
  JSON: new Set(['parse']),
  URL: new Set(['canParse', 'parse']),
  Buffer: new Set(['from', 'byteLength']),
  Response: new Set(['redirect', 'json']),
};

/**
 * Modules whose functions read their arguments: path and URL builders, file,
 * process and HTTP calls. A sink called twice on one checked value
 * (`axios.head(u)`, then `axios.get(u)`) is not a change between the two.
 */
const READING_MODULES: ReadonlySet<string> = new Set([
  'path',
  'path/posix',
  'path/win32',
  'url',
  'querystring',
  'child_process',
  'fs',
  'fs/promises',
  'http',
  'https',
  'undici',
  'axios',
  'got',
  'node-fetch',
  'next/navigation',
  'next/server',
]);

/** Methods of a response object, which write their argument out. */
const RESPONSE_METHODS: ReadonlySet<string> = new Set([
  'redirect',
  'send',
  'json',
  'jsonp',
  'status',
  'set',
  'header',
  'setHeader',
  'cookie',
  'render',
  'end',
  'write',
  'writeHead',
  'location',
  'type',
  'append',
  'sendFile',
  'download',
]);

/** Methods of a regex, list or set that compare their argument with what they hold. */
const CHECKING_METHODS: ReadonlySet<string> = new Set(['test', 'exec', 'includes', 'indexOf', 'has']);

const MAX_DEPTH = 8;

/** Peels type wrappers and the wrapper an optional chain adds, neither of which changes the value. */
export function peelChain(node: TSESTree.Node): TSESTree.Node {
  let current = peelTypeWrappers(node);
  while (current.type === AST_NODE_TYPES.ChainExpression) {
    current = peelTypeWrappers(current.expression);
  }
  return current;
}

/** True when `node` is a regex, a string, an array, or a `Set` or `Map` built here, in place or behind a `const`. */
function isBuiltInHolder(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  let held = peelChain(node);
  for (let depth = 0; depth < MAX_DEPTH && held.type === AST_NODE_TYPES.Identifier; depth += 1) {
    const variable = variableOf(held, sourceCode);
    const def = variable?.defs[0];
    if (
      variable === null ||
      !isConstBinding(variable) ||
      def?.type !== 'Variable' ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init === null
    ) {
      return false;
    }
    held = peelChain(def.node.init);
  }
  if (
    held.type === AST_NODE_TYPES.CallExpression &&
    held.callee.type === AST_NODE_TYPES.MemberExpression &&
    isGlobal(held.callee.object, 'Object', sourceCode) &&
    memberKey(held.callee) === 'freeze' &&
    held.arguments[0] !== undefined
  ) {
    held = peelChain(held.arguments[0]);
  }
  if (held.type === AST_NODE_TYPES.Literal || held.type === AST_NODE_TYPES.ArrayExpression) {
    return true;
  }
  if (held.type !== AST_NODE_TYPES.NewExpression && held.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const { callee } = held;
  return ['RegExp', 'Set', 'Map'].some((name) => isGlobal(callee, name, sourceCode));
}

/** Names that hold the global object, or run text as code. */
const GLOBAL_REACH: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self', 'eval', 'Function']);

/** The member read off `node` when the member itself is called: `console.log` in `console.log(x)`. */
function isMethodCallOn(node: TSESTree.Node | null): boolean {
  const member = node?.parent;
  return (
    member?.type === AST_NODE_TYPES.MemberExpression &&
    member.object === node &&
    memberKey(member) !== null &&
    member.parent.type === AST_NODE_TYPES.CallExpression &&
    member.parent.callee === member
  );
}

/**
 * True for a use of the global object, `eval` or `Function` that cannot
 * replace `console`: a test (`typeof window`, `window === undefined`), or a
 * read of a member by a fixed name that is none of these itself. A member
 * called `console` counts only as the object of a method call.
 */
function leavesConsole(node: TSESTree.Node): boolean {
  const use = node.parent;
  if (use?.type === AST_NODE_TYPES.UnaryExpression || use?.type === AST_NODE_TYPES.BinaryExpression) {
    return true;
  }
  if (use?.type !== AST_NODE_TYPES.MemberExpression || use.object !== node) {
    return false;
  }
  const key = memberKey(use);
  return key !== null && (key === 'console' ? isMethodCallOn(use) : !GLOBAL_REACH.has(key) || leavesConsole(use));
}

/** True for a string that names `console` as a key or an argument: `globals['console']`, `require('console')`. */
function isConsoleName(node: TSESTree.Node | null): boolean {
  const use = node?.parent;
  return (
    (use?.type === AST_NODE_TYPES.MemberExpression && use.property === node) ||
    use?.type === AST_NODE_TYPES.CallExpression ||
    use?.type === AST_NODE_TYPES.ImportDeclaration ||
    use?.type === AST_NODE_TYPES.ImportExpression
  );
}

const CONSOLE_MAY_CHANGE = new WeakMap<TSESTree.Node, boolean>();

/**
 * True when the file may replace a `console` method: it uses `console` other
 * than to call one of its methods, names it as a key or an argument, or uses
 * the global object other than to test it or read another member by a fixed
 * name. When unsure it is true, and a `console` call then counts like any
 * other call.
 */
function consoleMayChange(sourceCode: SourceCode): boolean {
  const known = CONSOLE_MAY_CHANGE.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const named = sourceCode.ast.tokens.some((token) => {
    if (token.type === 'String' || token.type === 'Template') {
      if (!/^['"`](?:node:)?console['"`]$/u.test(token.value)) {
        return false;
      }
      const node = sourceCode.getNodeByRangeIndex(token.range[0]);
      return isConsoleName(node?.type === AST_NODE_TYPES.TemplateElement ? (node.parent ?? null) : node);
    }
    return (
      token.type === 'Identifier' &&
      token.value === 'console' &&
      !isMethodCallOn(sourceCode.getNodeByRangeIndex(token.range[0]))
    );
  });
  const globalScope = sourceCode.scopeManager?.globalScope;
  const found =
    named ||
    [
      ...(globalScope?.through ?? []),
      ...[...GLOBAL_REACH].flatMap((name) => globalScope?.set.get(name)?.references ?? []),
    ].some(
      ({ identifier, isTypeReference }) =>
        GLOBAL_REACH.has(identifier.name as string) && isTypeReference !== true && !leavesConsole(identifier),
    );
  CONSOLE_MAY_CHANGE.set(sourceCode.ast, found);
  return found;
}

/** True when `node` is a response object, or a chain of calls on one (`res.status(400)`). */
function isResponse(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  let root = peelChain(node);
  while (root.type === AST_NODE_TYPES.CallExpression) {
    const callee = peelChain(root.callee);
    if (callee.type !== AST_NODE_TYPES.MemberExpression) {
      return false;
    }
    root = peelChain(callee.object);
  }
  return (
    root.type === AST_NODE_TYPES.Identifier &&
    (RESPONSE_NAMES.has(root.name) || handlerRole(root, sourceCode) === 'response')
  );
}

function isFromReadingModule(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  const binding = node.type === AST_NODE_TYPES.Identifier ? importedBinding(node, sourceCode) : null;
  return binding !== null && READING_MODULES.has(binding.module.replace(/^node:/u, ''));
}

/** `JSON.stringify(x)` with no replacer, or a literal or key list as one: a function is handed every value. */
function stringifiesPlainly(call: TSESTree.CallExpression | TSESTree.NewExpression): boolean {
  const replacer = call.arguments[1];
  return (
    replacer === undefined ||
    replacer.type === AST_NODE_TYPES.Literal ||
    replacer.type === AST_NODE_TYPES.ArrayExpression
  );
}

/**
 * True when a call is known to only read its arguments, so a request value
 * handed to it is still what it was: a global such as `String`, `fetch` or
 * `console.log`, a function of a built-in or HTTP module, a method of a
 * response, a check on a regex, list or set of this file, or a string built
 * by method. `bare` says the value itself is an argument, not an object
 * holding it. Every other call may change the value, a logger included.
 */
export function onlyReadsArguments(
  call: TSESTree.CallExpression | TSESTree.NewExpression,
  bare: boolean,
  sourceCode: SourceCode,
): boolean {
  if (rootShadowedByWith(call.callee, sourceCode)) {
    return false;
  }
  const callee = peelChain(call.callee);
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const reads = READING_FUNCTIONS.has(callee.name) || REQUEST_READING_FUNCTIONS.has(callee.name);
    return reads && isGlobal(callee, callee.name, sourceCode)
      ? bare || !ERROR_CONSTRUCTORS.has(callee.name)
      : isFromReadingModule(callee, sourceCode);
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const method = memberKey(callee);
  if (method === null) {
    return false;
  }
  if (CHECKING_METHODS.has(method) && isBuiltInHolder(callee.object, sourceCode)) {
    return true;
  }
  if (RESPONSE_METHODS.has(method) && isResponse(callee.object, sourceCode)) {
    return true;
  }
  let owner = peelChain(callee.object);
  // `path.posix.join(x)`, `fs.promises.readFile(x)`.
  if (owner.type === AST_NODE_TYPES.MemberExpression && isFromReadingModule(peelChain(owner.object), sourceCode)) {
    owner = peelChain(owner.object);
  }
  if (isFromReadingModule(owner, sourceCode)) {
    return true;
  }
  if (owner.type === AST_NODE_TYPES.Identifier && isGlobal(owner, owner.name, sourceCode)) {
    const reading = Object.hasOwn(READING_METHODS, owner.name) ? READING_METHODS[owner.name] : undefined;
    const more = Object.hasOwn(REQUEST_READING_METHODS, owner.name) ? REQUEST_READING_METHODS[owner.name] : undefined;
    if (more?.has(method) === true) {
      return true;
    }
    if (reading === 'any' || reading?.has(method) === true) {
      return owner.name === 'console'
        ? !consoleMayChange(sourceCode)
        : owner.name !== 'JSON' || stringifiesPlainly(call);
    }
  }
  return stringPieces(call, sourceCode) !== null;
}
