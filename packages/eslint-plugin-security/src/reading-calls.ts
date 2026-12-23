import { variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { isWriteTarget, rootShadowedByWith } from './utils';
import {
  importedBinding,
  isConstBinding,
  isGlobal,
  isReachableElsewhere,
  isResponseObject,
  memberKey,
  peelTypeWrappers,
  propertyKey,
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
export function isBuiltInHolder(node: TSESTree.Node, sourceCode: SourceCode): boolean {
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

/** `node` with the type wrappers and optional chains around it. */
function withWrappers(node: TSESTree.Node): TSESTree.Node {
  let outer = node;
  while (outer.parent !== undefined && peelChain(outer.parent) === peelChain(node)) {
    outer = outer.parent;
  }
  return outer;
}

/** True where a value is only tested: `typeof x`, `x === undefined`, `if (x)`, `x && y`. */
function isOnlyTested(node: TSESTree.Node, use: TSESTree.Node | undefined): boolean {
  switch (use?.type) {
    case AST_NODE_TYPES.UnaryExpression:
    case AST_NODE_TYPES.BinaryExpression:
    case AST_NODE_TYPES.ExpressionStatement:
      return true;
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return use.test === node;
    case AST_NODE_TYPES.LogicalExpression:
      return use.operator === '&&' && use.left === node;
    default:
      return false;
  }
}

/** The keys `const { a, b } = node` reads, or null for any other use or a key not known. */
function destructuredKeys(node: TSESTree.Node, use: TSESTree.Node | undefined): readonly string[] | null {
  if (
    use?.type !== AST_NODE_TYPES.VariableDeclarator ||
    use.init !== node ||
    use.id.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return null;
  }
  const keys = use.id.properties.map((property) =>
    property.type === AST_NODE_TYPES.Property ? propertyKey(property) : null,
  );
  return keys.every((key) => key !== null) ? keys : null;
}

/**
 * True for a use of the `console` object that cannot replace one of its
 * methods: a test, a method called, or a method read as a value
 * (`start().catch(console.error)`, `const { warn } = console`). Handing the
 * object itself to anything, or writing one of its members, can.
 */
function keepsConsole(node: TSESTree.Node): boolean {
  const outer = withWrappers(node);
  const use = outer.parent;
  if (use?.type === AST_NODE_TYPES.MemberExpression && use.object === outer) {
    const member = withWrappers(use);
    // `console.valueOf()` is the object again.
    return memberKey(use) !== 'valueOf' && (member.parent === undefined || !isWriteTarget(member, member.parent));
  }
  if (use?.type === AST_NODE_TYPES.CallExpression && use.arguments[0] === outer) {
    // `console.log.bind(console)` gives the object to its own method.
    const callee = peelChain(use.callee);
    const method = callee.type === AST_NODE_TYPES.MemberExpression ? peelChain(callee.object) : null;
    const owner = method?.type === AST_NODE_TYPES.MemberExpression ? peelChain(method.object) : null;
    return (
      callee.type === AST_NODE_TYPES.MemberExpression &&
      ['bind', 'call', 'apply'].includes(memberKey(callee) ?? '') &&
      owner?.type === AST_NODE_TYPES.Identifier &&
      owner.name === 'console'
    );
  }
  return isOnlyTested(outer, use) || destructuredKeys(outer, use) !== null;
}

/**
 * True for a use of the global object, `eval` or `Function` that cannot
 * replace `console`: a test (`typeof window`, `window === undefined`), a read
 * or write of a member by a fixed name that is none of these itself, or a
 * `const` name for the object that is used in no other way. A member called
 * `console` is held to the same as `console` itself.
 */
function leavesConsole(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  const outer = withWrappers(node);
  const use = outer.parent;
  if (use?.type === AST_NODE_TYPES.MemberExpression && use.object === outer) {
    const key = memberKey(use);
    if (key === 'console') {
      const member = withWrappers(use);
      return member.parent !== undefined && !isWriteTarget(member, member.parent) && keepsConsole(use);
    }
    return key !== null && (!GLOBAL_REACH.has(key) || leavesConsole(use, sourceCode));
  }
  if (
    use?.type === AST_NODE_TYPES.VariableDeclarator &&
    use.init === outer &&
    use.id.type === AST_NODE_TYPES.Identifier
  ) {
    const variable = variableOf(use.id, sourceCode);
    return (
      variable !== null &&
      isConstBinding(variable) &&
      !isReachableElsewhere(variable) &&
      variable.references.every(
        ({ identifier, init }) => init === true || leavesConsole(identifier, sourceCode),
      )
    );
  }
  return (
    isOnlyTested(outer, use) ||
    destructuredKeys(outer, use)?.every((key) => key !== 'console' && !GLOBAL_REACH.has(key)) === true
  );
}

const RENAMED_LOADER = new WeakMap<TSESTree.Node, boolean>();

/** True when the file may load modules under a name of its own: `const load = createRequire(url)`, `const r = require`. */
function hasRenamedLoader(sourceCode: SourceCode): boolean {
  let found = RENAMED_LOADER.get(sourceCode.ast);
  if (found === undefined) {
    found = sourceCode.ast.tokens.some(
      (token, index, tokens) =>
        token.type === 'Identifier' &&
        (['createRequire', 'getBuiltinModule'].includes(token.value) ||
          (token.value === 'require' && !['(', '.'].includes(tokens[index + 1]?.value ?? ''))),
    );
    RENAMED_LOADER.set(sourceCode.ast, found);
  }
  return found;
}

/** True for a string that may stand for the `console` module: imported, or given to `require` or a renamed one. */
function loadsConsole(name: TSESTree.Node | null, sourceCode: SourceCode): boolean {
  const use = name?.parent;
  if (use?.type !== AST_NODE_TYPES.CallExpression) {
    return use?.type === AST_NODE_TYPES.ImportDeclaration || use?.type === AST_NODE_TYPES.ImportExpression;
  }
  const callee = peelChain(use.callee);
  return (
    (callee.type === AST_NODE_TYPES.Identifier && callee.name === 'require') ||
    (callee.type === AST_NODE_TYPES.MemberExpression && memberKey(callee) === 'require') ||
    hasRenamedLoader(sourceCode)
  );
}

/** True when `member`, called `console`, is read off something other than a binding of this file. */
function isGlobalMember(member: TSESTree.MemberExpression, sourceCode: SourceCode): boolean {
  let root = peelChain(member.object);
  while (root.type === AST_NODE_TYPES.MemberExpression) {
    root = peelChain(root.object);
  }
  const def = root.type === AST_NODE_TYPES.Identifier ? variableOf(root, sourceCode)?.defs[0] : undefined;
  // In a script, `const page = this` names the global object.
  return (
    def === undefined ||
    (def.type === 'Variable' && def.node.init !== null && peelChain(def.node.init).type === AST_NODE_TYPES.ThisExpression)
  );
}

const CONSOLE_MAY_CHANGE = new WeakMap<TSESTree.Node, boolean>();

/**
 * True when the file may replace a `console` method: it hands the `console`
 * object on, writes one of its members, loads it as a module, or lets the
 * global object out of sight. When unsure it is true, and a `console` call
 * then counts like any other call.
 */
function consoleMayChange(sourceCode: SourceCode): boolean {
  const known = CONSOLE_MAY_CHANGE.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const named = sourceCode.ast.tokens.some((token, index, tokens) => {
    const isText = token.type === 'String' || token.type === 'Template';
    const isName = isText
      ? /^['"`](?:node:)?console['"`]$/u.test(token.value)
      : token.value === 'console' && ['.', '?.'].includes(tokens[index - 1]?.value ?? '');
    if (!isName) {
      return false;
    }
    const found = sourceCode.getNodeByRangeIndex(token.range[0]);
    const node = found?.type === AST_NODE_TYPES.TemplateElement ? (found.parent ?? null) : found;
    const member = node?.parent;
    // `frames.console`, `this['console']`: a member of what may be the global object.
    if (member?.type === AST_NODE_TYPES.MemberExpression && member.property === node) {
      return isGlobalMember(member, sourceCode) && !leavesConsole(member.object, sourceCode);
    }
    return isText && loadsConsole(node, sourceCode);
  });
  const globalScope = sourceCode.scopeManager?.globalScope;
  const names = ['console', ...GLOBAL_REACH];
  const found =
    named ||
    [
      ...(globalScope?.through ?? []),
      ...names.flatMap((name) => globalScope?.set.get(name)?.references ?? []),
    ].some(({ identifier, isTypeReference }) => {
      if (isTypeReference === true || !names.includes(identifier.name as string)) {
        return false;
      }
      return identifier.name === 'console' ? !keepsConsole(identifier) : !leavesConsole(identifier, sourceCode);
    });
  CONSOLE_MAY_CHANGE.set(sourceCode.ast, found);
  return found;
}

const OWN_LOCALE_COMPARE = new WeakMap<TSESTree.Node, boolean>();

/** True when the file names `localeCompare` other than to call it, as it does to give an object one of its own. */
function hasOwnLocaleCompare(sourceCode: SourceCode): boolean {
  let found = OWN_LOCALE_COMPARE.get(sourceCode.ast);
  if (found === undefined) {
    found = sourceCode.ast.tokens.some(
      (token, index, tokens) =>
        /^['"`]?localeCompare['"`]?$/u.test(token.value) &&
        !(['.', '?.'].includes(tokens[index - 1]?.value ?? '') && ['(', '?.'].includes(tokens[index + 1]?.value ?? '')),
    );
    OWN_LOCALE_COMPARE.set(sourceCode.ast, found);
  }
  return found;
}

/** `a.localeCompare(b)` in the comparator of a `sort`, where both are elements of the list. */
export function comparesElements(
  call: TSESTree.CallExpression | TSESTree.NewExpression,
  sourceCode: SourceCode,
): boolean {
  const callee = peelChain(call.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression || memberKey(callee) !== 'localeCompare') {
    return false;
  }
  let receiver = peelChain(callee.object);
  while (receiver.type === AST_NODE_TYPES.MemberExpression) {
    receiver = peelChain(receiver.object);
  }
  const def = receiver.type === AST_NODE_TYPES.Identifier ? variableOf(receiver, sourceCode)?.defs[0] : undefined;
  const sort = def?.type === 'Parameter' ? def.node.parent : undefined;
  return (
    sort?.type === AST_NODE_TYPES.CallExpression &&
    sort.callee.type === AST_NODE_TYPES.MemberExpression &&
    ['sort', 'toSorted'].includes(memberKey(sort.callee) ?? '') &&
    !hasOwnLocaleCompare(sourceCode)
  );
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
  return root.type === AST_NODE_TYPES.Identifier && isResponseObject(root, sourceCode);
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
