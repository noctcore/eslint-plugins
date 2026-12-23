import { isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { ANY_KEYS, ENTRY_NAME, isOpen, type Key, memberKey, type Path, WHOLE_REQUEST } from './count-paths';
import { unwrap } from './expressions';
import { importedBinding } from './value-flow';

/*
 * What the request object hands over, and the functions that read or copy it,
 * by name. Shared by the two walks that trace a count to the request
 * (`./request-count`, `./request-routes`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

/** Nest parameter decorators that bind request input. */
const REQUEST_DECORATORS: ReadonlySet<string> = new Set(['Body', 'Query', 'Param', 'Headers']);
/** Keys that lead from one request object to another (`ctx.request`, `c.req`). */
export const REQUEST_HOPS: ReadonlySet<string> = new Set(['req', 'request']);
/** Keys that lead to the object a request hangs off (`event.node.req`, `this.ctx.request`). */
export const CONTEXT_KEYS: ReadonlySet<string> = new Set(['ctx', 'context', 'event', 'node', 'res', 'raw']);
/** Functions that hand over the request, or its context (`getRequest()`, `useRequestEvent()`). */
export const REQUEST_GETTER = /^(?:get|use)\w*(?:request|req|ctx|context|event)$/iu;
/** Keys of a request that still give the request: the object underneath, a copy, a stream method that returns it. */
export const SAME_REQUEST: ReadonlySet<string> = new Set([
  ...REQUEST_HOPS,
  'raw',
  'clone',
  'setEncoding',
  'on',
  'once',
  'addListener',
  'pause',
  'resume',
]);
/** Methods of the request as a stream that give its chunks. */
export const STREAM_METHODS: ReadonlySet<string> = new Set(['pipe', 'pipeThrough', 'toArray', 'iterator', 'values', 'map', 'filter', 'reduce']);
/** Request fields and readers that hand over an object whose properties the requester names. */
const OBJECT_FIELDS: ReadonlySet<string> = new Set([
  'query',
  'params',
  'body',
  'headers',
  'cookies',
  'json',
  'parseBody',
  'valid',
  'param',
  'queries',
  'header',
]);
/** Request fields and readers that hand over text, or a container of text: input only once it is parsed. */
const TEXT_FIELDS: ReadonlySet<string> = new Set([
  'url',
  'originalUrl',
  'nextUrl',
  'href',
  'search',
  'querystring',
  'rawBody',
  'rawHeaders',
  'text',
  'formData',
  'arrayBuffer',
  'blob',
  'bytes',
  'read',
  'file',
  'files',
  'get',
]);
/** Request fields with entries whose names the requester picks. */
const NAMED_ENTRIES: ReadonlySet<string> = new Set(['formData', 'headers', 'nextUrl']);
/** Methods that read the request wherever the request object is held (`const { req } = c; req.json()`). */
export const READER_METHODS: ReadonlySet<string> = new Set([
  'json',
  'parseBody',
  'valid',
  'param',
  'queries',
  'text',
  'formData',
  'get',
  'header',
]);
/** Readers that return a string (or a list of strings) when they are asked for one name. */
export const NAMED_TEXT_READERS: ReadonlySet<string> = new Set(['query', 'queries', 'get', 'header']);
/** Methods that return a new list, whose own `length` is a number. */
export const LIST_METHODS: ReadonlySet<string> = new Set([
  'map',
  'filter',
  'split',
  'slice',
  'concat',
  'flat',
  'flatMap',
  'reverse',
  'sort',
  'toSorted',
  'toReversed',
  'splice',
  'toSpliced',
  'fill',
  'with',
]);
/** List methods whose arguments become elements of the list they return. */
export const FILLING_METHODS: ReadonlySet<string> = new Set(['concat', 'fill', 'with', 'toSpliced']);
/** Methods that return one element of a list. */
export const ELEMENT_METHODS: ReadonlySet<string> = new Set(['at', 'pop', 'shift', 'find', 'findLast']);
/** Methods that return a number or a boolean, which holds no text of the receiver. */
export const NUMBER_METHODS: ReadonlySet<string> = new Set([
  'indexOf',
  'lastIndexOf',
  'findIndex',
  'findLastIndex',
  'search',
  'charCodeAt',
  'codePointAt',
  'localeCompare',
  'includes',
  'startsWith',
  'endsWith',
  'some',
  'every',
  'test',
  'has',
]);
/** Functions whose result holds the text of their arguments. */
export const TEXT_FUNCTIONS: ReadonlySet<string> = new Set([
  'String',
  'String.fromCharCode',
  'decodeURIComponent',
  'decodeURI',
  'encodeURIComponent',
  'encodeURI',
  'escape',
  'unescape',
  'atob',
  'btoa',
  'URL',
  'URLSearchParams',
  'JSON.stringify',
  'Buffer',
  'Buffer.from',
  'Uint8Array',
]);
/** Methods that decode their argument: `new TextDecoder().decode(bytes)`, `gunzipSync(body)`, `decoder.write(chunk)`. */
export const DECODING_METHOD = /^(?:write|\w*(?:decode|decrypt|decompress|inflate|gunzip|unzip)(?:sync)?)$/iu;
/** Functions that return a copy, a part or a view of their first argument. */
export const COPY_FUNCTIONS: ReadonlySet<string> = new Set([
  'clone',
  'cloneDeep',
  'structuredClone',
  'freeze',
  'seal',
  'pick',
  'omit',
]);
export const COPY_CALLS: ReadonlySet<string> = new Set(['Object', 'Object.create', 'Proxy']);
/**
 * Parsers that return whatever object the text describes. A schema's `parse`,
 * a `decode` and a bare `parse` are not in it: what they return has the shape
 * the file asked for.
 */
export const DATA_PARSER =
  /^(?:(?:json5?|superjson|qs|querystring|ya?ml)\.(?:parse|load|deserialize)|(?:\w+\.)?(?:\w*parse\w*json|\w*json\w*parse))$/iu;
/** Functions that read the body of the request they are given, and may parse it (`readBody(req)`). */
export const BODY_READER = /^(?:read|parse|get|collect)?(?:request|req)?(?:(?:json|form)?body|json|formdata)$|^(?:read|parse)?form$/iu;
/** Functions that hand the body over as text or bytes (`getRawBody(req)`, `text(req)`). */
export const RAW_BODY_READER = /^(?:(?:read|parse|get|collect)?raw(?:request|req)?(?:body)?|(?:read|get)?(?:text|buffer|arraybuffer|blob)(?:body)?)$/iu;
/**
 * True for the name of a parameter a Nest decorator binds to request input:
 * `@Body() dto`, `@Query() query = {}`, `@Body() { items }`, also from a
 * namespace (`@common.Body()`) and under another name, in either direction
 * (`import { Body as Payload }`, `import { TypedBody as Body }`).
 */
export function isRequestDecorated(name: TSESTree.Node, sourceCode: SourceCode): boolean {
  for (let holder: TSESTree.Node | undefined = name; holder != null && !isFunctionNode(holder); holder = holder.parent) {
    const decorators =
      'decorators' in holder && Array.isArray(holder.decorators) ? (holder.decorators as TSESTree.Decorator[]) : [];
    if (decorators.some((decorator) => decoratorNames(decorator, sourceCode).some((key) => REQUEST_DECORATORS.has(key ?? '')))) {
      return true;
    }
  }
  return false;
}

/** The names a decorator goes by: the one the file uses, and the one it is exported under. */
function decoratorNames(decorator: TSESTree.Decorator, sourceCode: SourceCode): Key[] {
  const expression = unwrap(decorator.expression);
  const callee = expression.type === AST_NODE_TYPES.CallExpression ? unwrap(expression.callee) : expression;
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    return [memberKey(callee)];
  }
  return callee.type === AST_NODE_TYPES.Identifier ? [callee.name, importedBinding(callee, sourceCode)?.imported ?? null] : [];
}

/**
 * True when a path read off the request object holds input: an object the
 * requester fills, or text about to be parsed. With `isExact`, not for a count
 * of a string the server made: a header, or the name or value in an iterated
 * list of cookies.
 */
export function readsInput(want: Path, text: boolean, isExact = false): boolean {
  const key = want.find((candidate) => candidate === null || !SAME_REQUEST.has(candidate));
  if (key === undefined) {
    // The stream of its own body: `for await (const chunk of req)`.
    return text;
  }
  const last = want.at(-1);
  if (last === WHOLE_REQUEST) {
    return key === WHOLE_REQUEST;
  }
  if (last === ENTRY_NAME) {
    return key !== null && NAMED_ENTRIES.has(key);
  }
  if (isExact && !text && isStringOf(key, want.slice(want.indexOf(key) + 1))) {
    return false;
  }
  return isOpen(key) || OBJECT_FIELDS.has(key ?? '') || (text && TEXT_FIELDS.has(key ?? ''));
}

/** True when the count at the end of `rest` is one of a string: `headers.accept`, `[, value] of cookies`. */
function isStringOf(field: Key, rest: Path): boolean {
  if (field === 'headers') {
    return rest.length > 1 && rest[0] !== ANY_KEYS;
  }
  return field === 'cookies' && rest[0] === null && (rest[1] === '0' || rest[1] === '1');
}

/**
 * True when a path goes through a request object held elsewhere and on to a
 * named input field (`c.req.query`). With `isExact`, only when everything
 * before it is known to hold a request (`event.node.req`): a list of log
 * entries may have a column called `request`.
 */
export function readsThroughHop(want: Path, text: boolean, isExact = false): boolean {
  const hop = want.findIndex((key) => key !== null && REQUEST_HOPS.has(key));
  if (hop === -1 || (isExact && !want.slice(0, hop).every((key) => CONTEXT_KEYS.has(key ?? '')))) {
    return false;
  }
  const next = want[hop + 1];
  // `for await (const chunk of event.node.req)`. A column may be called `request`.
  return next === undefined ? text && want[hop] === 'req' : next !== null && readsInput(want.slice(hop), text, isExact);
}
