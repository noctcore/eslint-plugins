import path from 'node:path';

import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { type GuardContext, isProvenSafeValue } from './guards';
import { type HtmlContext, isUrlAttribute } from './html-context';
import { withMayShadow } from './utils';
import { flowStep, importedBinding, isReachableElsewhere, markupObjectAt, stringPieces, withArguments } from './value-flow';

/*
 * Whether a runtime value is safe where it lands in HTML (`./html-context`),
 * for `no-unescaped-html-response`.
 *
 * A value is safe in a context when it is a constant (a literal, a number, a
 * boolean), a value a guard proves for that context (`./guards`), or the
 * result of an encoder that is enough there. Encoders are recognized by their
 * import (`import { encode } from 'he'`), never by a bare name that any
 * method may share (`mysql.escape`), apart from the configured `sanitizers`.
 * Sanitizer options that switch protection off (`allowedTags: false`,
 * `RETURN_DOM`, an `on*` attribute) make the call count as no sanitizer.
 */

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;

/**
 * What an encoder's output is safe for.
 *
 *  - `escape-all`: `&<>"'` encoded (escape-html, he, lodash `escape`).
 *  - `escape-quot`: `&<>"` encoded: a configured escaper, or a `.replace`
 *    chain without `'`.
 *  - `escape-text`: `&<>` only (entities `escapeText`).
 *  - `sanitized`: markup with the dangerous parts removed (DOMPurify,
 *    sanitize-html, xss, React rendering): safe as element content only.
 *  - `url-component`: `encodeURIComponent`: no space, quote, `<`, `>`, `&` or
 *    `:`, but `'` stays.
 *  - `url-escape`: the global `escape`, which also encodes `'`.
 *  - `script-json`: serialized for a script element (serialize-javascript,
 *    htmlescape), with `<` written as `<`.
 */
export type Encoding =
  | 'escape-all'
  | 'escape-quot'
  | 'escape-text'
  | 'sanitized'
  | 'url-component'
  | 'url-escape'
  | 'script-json';

const SAFE_IN: Readonly<Record<Encoding, ReadonlySet<HtmlContext>>> = {
  'escape-all': new Set(['text', 'rcdata', 'attr-dq', 'attr-sq']),
  'escape-quot': new Set(['text', 'rcdata', 'attr-dq']),
  'escape-text': new Set(['text', 'rcdata']),
  sanitized: new Set(['text']),
  'url-component': new Set(['text', 'rcdata', 'attr-dq', 'attr-unquoted', 'url-dq', 'url-unquoted']),
  'url-escape': new Set(['text', 'rcdata', 'attr-dq', 'attr-sq', 'attr-unquoted', 'url-dq', 'url-sq', 'url-unquoted']),
  'script-json': new Set(['text', 'rcdata', 'script']),
};

/** Where a `.replace` step that writes `<br>` or entities leaves an escaped value safe. */
const MARKUP_SAFE: ReadonlySet<HtmlContext> = new Set(['text', 'rcdata', 'attr-dq', 'attr-sq']);

/** True when an encoding's output is safe in `context`. */
export function encodingSafeIn(encoding: Encoding, context: HtmlContext): boolean {
  return SAFE_IN[encoding].has(context);
}

type OptionsCheck = (call: TSESTree.CallExpression, judge: HtmlSafety) => boolean;

interface Encoder {
  readonly encoding: Encoding;
  /** True when the call's options keep the protection on. Without one, any extra argument is refused. */
  readonly options?: OptionsCheck;
}

interface ModuleSpec {
  /** What calling the default export (or the `require` result) does. */
  readonly callable?: Encoder;
  /** Exports, also reached as methods of the default export or namespace. */
  readonly named: Readonly<Record<string, Encoder>>;
  /** Calling the default export with a window returns an instance (dompurify). */
  readonly factory?: boolean;
}

const ESCAPE_ALL: Encoder = { encoding: 'escape-all' };
const HE_ENCODE: Encoder = { encoding: 'escape-all', options: (call, judge) => judge.heOptionsSafe(call) };
const SANITIZE_HTML: Encoder = { encoding: 'sanitized', options: (call, judge) => judge.sanitizeHtmlOptionsSafe(call) };
const XSS: Encoder = { encoding: 'sanitized', options: (call, judge) => judge.xssOptionsSafe(call) };
const DOMPURIFY: Encoder = { encoding: 'sanitized', options: (call, judge) => judge.domPurifyOptionsSafe(call) };
const REACT_RENDER: Encoder = { encoding: 'sanitized', options: (call, judge) => judge.reactRenderSafe(call) };
const SERIALIZE: Encoder = { encoding: 'script-json', options: (call, judge) => judge.serializeOptionsSafe(call) };
const SCRIPT_JSON: Encoder = { encoding: 'script-json' };

const REACT_DOM_SERVER: ModuleSpec = {
  named: { renderToString: REACT_RENDER, renderToStaticMarkup: REACT_RENDER },
};

/** Escaping and sanitizing modules, by import source. */
const MODULES: Readonly<Record<string, ModuleSpec>> = {
  he: { named: { encode: HE_ENCODE, escape: ESCAPE_ALL } },
  entities: {
    named: {
      encode: ESCAPE_ALL,
      encodeHTML: ESCAPE_ALL,
      encodeHTML4: ESCAPE_ALL,
      encodeHTML5: ESCAPE_ALL,
      encodeXML: ESCAPE_ALL,
      escape: ESCAPE_ALL,
      escapeUTF8: ESCAPE_ALL,
      escapeText: { encoding: 'escape-text' },
    },
  },
  'escape-html': { callable: ESCAPE_ALL, named: {} },
  'html-escaper': { named: { escape: ESCAPE_ALL } },
  'escape-goat': { named: { htmlEscape: ESCAPE_ALL } },
  lodash: { named: { escape: ESCAPE_ALL } },
  'lodash-es': { named: { escape: ESCAPE_ALL } },
  underscore: { named: { escape: ESCAPE_ALL } },
  'lodash.escape': { callable: ESCAPE_ALL, named: {} },
  'lodash/escape': { callable: ESCAPE_ALL, named: {} },
  'lodash-es/escape': { callable: ESCAPE_ALL, named: {} },
  validator: { named: { escape: ESCAPE_ALL } },
  'validator/lib/escape': { callable: ESCAPE_ALL, named: {} },
  xss: { callable: XSS, named: { filterXSS: XSS } },
  'sanitize-html': { callable: SANITIZE_HTML, named: {} },
  dompurify: { named: { sanitize: DOMPURIFY }, factory: true },
  'isomorphic-dompurify': { named: { sanitize: DOMPURIFY } },
  'react-dom/server': REACT_DOM_SERVER,
  'react-dom/server.node': REACT_DOM_SERVER,
  'react-dom/server.edge': REACT_DOM_SERVER,
  'react-dom/server.browser': REACT_DOM_SERVER,
  'serialize-javascript': { callable: SERIALIZE, named: {} },
  htmlescape: { callable: SCRIPT_JSON, named: { htmlescape: SCRIPT_JSON } },
};

/** Modules with shared default options that every call reads: where they hang, and the call that reads them. */
const SHARED_DEFAULTS: Readonly<Record<string, { readonly fields: ReadonlySet<string>; readonly encoder: Encoder }>> = {
  'sanitize-html': { fields: new Set(['defaults']), encoder: SANITIZE_HTML },
  xss: { fields: new Set(['whiteList', 'allowList']), encoder: XSS },
};

/** Global functions that encode, called by name and not shadowed. */
const GLOBAL_ENCODERS: Readonly<Record<string, Encoding>> = {
  encodeURIComponent: 'url-component',
  escape: 'url-escape',
};

/** Global functions that turn escapes back into the characters they stand for, called by name and not shadowed. */
const GLOBAL_DECODERS: ReadonlySet<string> = new Set(['decodeURIComponent', 'decodeURI', 'unescape', 'atob']);

interface DecoderSpec {
  /** True when the default export (or the `require` result) is the decoder. */
  readonly callable?: boolean;
  /** Exports that decode, also reached as methods of the default export or namespace. */
  readonly named: ReadonlySet<string>;
}

const UNESCAPE: DecoderSpec = { named: new Set(['unescape']) };
const UNESCAPE_DEFAULT: DecoderSpec = { callable: true, named: new Set() };

/** Functions that turn character references back into characters, by import source. */
const DECODERS: Readonly<Record<string, DecoderSpec>> = {
  he: { named: new Set(['decode', 'unescape']) },
  entities: {
    named: new Set([
      'decode',
      'decodeStrict',
      'decodeHTML',
      'decodeHTMLStrict',
      'decodeHTMLAttribute',
      'decodeHTML4',
      'decodeHTML4Strict',
      'decodeHTML5',
      'decodeHTML5Strict',
      'decodeXML',
      'decodeXMLStrict',
    ]),
  },
  'html-entities': { named: new Set(['decode', 'decodeEntity']) },
  'html-escaper': UNESCAPE,
  'escape-goat': { named: new Set(['htmlUnescape']) },
  lodash: UNESCAPE,
  'lodash-es': UNESCAPE,
  underscore: UNESCAPE,
  validator: UNESCAPE,
  'lodash.unescape': UNESCAPE_DEFAULT,
  'lodash/unescape': UNESCAPE_DEFAULT,
  'lodash-es/unescape': UNESCAPE_DEFAULT,
  'validator/lib/unescape': UNESCAPE_DEFAULT,
};

/** Tags that let script or a new document in when a sanitizer allows them. */
const DANGEROUS_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'textarea',
  'option',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'noscript',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
  'template',
  'svg',
  'math',
]);
/** DOMPurify keeps `style` safe itself; the rest it does not. */
const DOMPURIFY_DANGEROUS_TAGS: ReadonlySet<string> = new Set(
  [...DANGEROUS_TAGS].filter((tag) => tag !== 'style').concat(['iframe']),
);
const DANGEROUS_SCHEMES: ReadonlySet<string> = new Set(['javascript', 'vbscript']);
/** Tags where a `data:` URL is only media, never a document or a script. */
const DATA_URI_MEDIA_TAGS: ReadonlySet<string> = new Set(['img', 'audio', 'video', 'source', 'image', 'track']);
/** Tags whose `src` loads a document, where a `data:text/html` URL runs script. */
const FRAME_TAGS: ReadonlySet<string> = new Set(['iframe', 'frame']);
/** Array methods that only read: they return a primitive or a new array of the same items. */
const COPYING_METHODS: ReadonlySet<string> = new Set(['concat', 'slice', 'includes', 'indexOf', 'lastIndexOf', 'join', 'at']);
const MAX_SCAN = 200_000;
const NUMERIC_GLOBALS: ReadonlySet<string> = new Set(['Number', 'parseInt', 'parseFloat', 'Boolean', 'isNaN', 'isFinite']);
const NUMERIC_METHODS: ReadonlySet<string> = new Set(['toFixed', 'toPrecision', 'toExponential']);
/** `Date` methods whose result is a number or an ISO stamp. */
const DATE_METHODS: ReadonlySet<string> = new Set([
  'toISOString',
  'toJSON',
  'getTime',
  'valueOf',
  'getFullYear',
  'getMonth',
  'getDate',
  'getDay',
  'getHours',
  'getMinutes',
  'getSeconds',
  'getMilliseconds',
  'getUTCFullYear',
  'getUTCMonth',
  'getUTCDate',
  'getUTCDay',
  'getUTCHours',
  'getUTCMinutes',
  'getUTCSeconds',
  'getUTCMilliseconds',
  'getTimezoneOffset',
]);
/** Array methods that do not change the array. */
const READ_ONLY_ARRAY_METHODS: ReadonlySet<string> = new Set([
  'length',
  'map',
  'filter',
  'forEach',
  'join',
  'includes',
  'some',
  'every',
  'find',
  'findIndex',
  'slice',
  'indexOf',
  'at',
  'entries',
  'keys',
  'values',
]);
/** Fields of a request object that hold the requester's input. */
const REQUEST_FIELDS: ReadonlySet<string> = new Set(['query', 'params', 'body', 'headers', 'cookies', 'files', 'file']);
const REQUEST_OBJECTS: ReadonlySet<string> = new Set(['req', 'request', 'ctx']);
/** Nest parameter decorators that bind request input. */
const REQUEST_DECORATORS: ReadonlySet<string> = new Set(['Body', 'Query', 'Param', 'Headers']);
/** The ones that bind one field of the request when they name it (`@Query('q')`). */
const FIELD_DECORATORS: ReadonlySet<string> = new Set(['Query', 'Param', 'Headers']);
/** Words of a callee, import or module name that say a call may hand back what the requester sent, or what was put there before. */
const READER_WORDS: ReadonlySet<string> = new Set(
  `parse parser parsed decode decoder deserialize unserialize unescape json text body form query querystring qs param params header
  headers cookie cookies valid validated payload input read req request ctx context event multipart store cache session state locals`.split(/\s+/u),
);
/** Undeclared names that hand back their argument, or stand for something of this file. */
const NOT_OUTSIDE = new Set('JSON Object Array Reflect Promise arguments require module exports globalThis window self global'.split(' '));
/** Methods that read a list and leave its count alone. */
const LIST_READS = new Set('map filter slice some every find findIndex includes indexOf join forEach'.split(' '));
/** The characters an escaper must encode for each coverage level. */
const ESCAPE_QUOT_CHARS = ['&', '<', '>', '"'];
const ESCAPE_ALL_CHARS = [...ESCAPE_QUOT_CHARS, "'"];
/** Characters a replacement may not write once the value is escaped. */
const MARKUP = /[<>"'`]/u;
/** A replacement that writes only plain text, `<br>` tags and character references. */
const SAFE_MARKUP = /^(?:[^<>"'`&]|<br\s*\/?>|&(?:[a-z]+|#\d+|#x[\da-f]+);)*$/iu;
const MAX_DEPTH = 8;
const MAX_CLASS = 512;

/** How an import binds a module: a named export, the default export, or the namespace. */
export interface ModuleBinding {
  readonly module: string;
  /** The export name, `default`, or `*` for a namespace or a whole `require`. */
  readonly imported: string;
}

export interface HtmlSafetyOptions {
  /** Configured escapers called by bare name (`escapeHtml`). */
  readonly sanitizerNames: ReadonlySet<string>;
  /** Configured escapers by callee text (`utils.escapeHtml`). */
  readonly sanitizerTexts: ReadonlySet<string>;
  /** The path of the file linted, to tell when it loads itself. */
  readonly filename: string;
}

export function unwrap(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  for (;;) {
    if (
      current.type === AST_NODE_TYPES.TSAsExpression ||
      current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.type === AST_NODE_TYPES.TSNonNullExpression ||
      current.type === AST_NODE_TYPES.TSTypeAssertion ||
      current.type === AST_NODE_TYPES.TSInstantiationExpression
    ) {
      current = current.expression;
    } else if (current.type === AST_NODE_TYPES.AwaitExpression) {
      current = current.argument;
    } else if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

/** The name of a member's property: `a.b` and `a['b']`. */
export function propertyName(node: TSESTree.MemberExpression): string | null {
  if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier) {
    return node.property.name;
  }
  return node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === 'string'
    ? node.property.value
    : null;
}

/** The key of a non-computed object property, or a string or number literal key. */
export function propertyKey(property: TSESTree.Property): string | null {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
}

/** The text of a string literal or of a template without expressions. */
export function staticString(node: TSESTree.Node): string | null {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.Literal && typeof inner.value === 'string') {
    return inner.value;
  }
  if (inner.type === AST_NODE_TYPES.TemplateLiteral && inner.expressions.length === 0) {
    return inner.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('');
  }
  return null;
}

type FunctionNode = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | TSESTree.FunctionDeclaration;

/**
 * The expression a function returns when its body is that expression, or a
 * block of `const` declarations ending in its only `return`.
 */
export function returnedExpression(fn: FunctionNode): TSESTree.Expression | null {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return fn.body;
  }
  const statements = fn.body.body;
  const last = statements.at(-1);
  const declarationsOnly = statements
    .slice(0, -1)
    .every((statement) => statement.type === AST_NODE_TYPES.VariableDeclaration && statement.kind === 'const');
  return last?.type === AST_NODE_TYPES.ReturnStatement && last.argument !== null && declarationsOnly
    ? last.argument
    : null;
}

/* ---------------------------------------------------------------------------
 * Regex and string patterns of a `.replace` step
 * ------------------------------------------------------------------------ */

interface PatternInfo {
  /** Every character a match can consume. */
  readonly matchable: ReadonlySet<string>;
  /** Characters every occurrence of which a global replace consumes. */
  readonly covers: ReadonlySet<string>;
}

interface Atom {
  readonly chars: ReadonlySet<string>;
  readonly min: number;
}

function withCase(chars: Set<string>): Set<string> {
  for (const char of [...chars]) {
    chars.add(char.toLowerCase());
    chars.add(char.toUpperCase());
  }
  return chars;
}

/** One escaped character after `\` at `index` (the backslash), or null when it is a class or unsupported. */
function escapedChar(pattern: string, index: number): { char: string; length: number } | null {
  const next = pattern[index + 1];
  if (next === undefined) {
    return null;
  }
  const controls: Record<string, string> = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', '0': '\0' };
  if (next in controls && !(next === '0' && /\d/u.test(pattern[index + 2] ?? ''))) {
    return { char: controls[next] ?? '', length: 2 };
  }
  const hex = /^x([\da-f]{2})/iu.exec(pattern.slice(index + 1));
  if (hex?.[1] !== undefined) {
    return { char: String.fromCharCode(Number.parseInt(hex[1], 16)), length: 4 };
  }
  const unicode = /^u([\da-f]{4})/iu.exec(pattern.slice(index + 1));
  if (unicode?.[1] !== undefined) {
    return { char: String.fromCharCode(Number.parseInt(unicode[1], 16)), length: 6 };
  }
  // Classes (`\d`, `\w`, `\s`, `\p{...}`), boundaries and back references are not read.
  return /[a-z\d]/iu.test(next) ? null : { char: next, length: 2 };
}

function parseClass(pattern: string, start: number): { chars: Set<string>; end: number } | null {
  let i = start + 1;
  if (pattern[i] === '^') {
    return null;
  }
  const chars = new Set<string>();
  const items: string[] = [];
  while (i < pattern.length && pattern[i] !== ']') {
    let char = pattern[i] ?? '';
    let length = 1;
    if (char === '\\') {
      const escaped = escapedChar(pattern, i);
      if (escaped === null) {
        return null;
      }
      char = escaped.char;
      length = escaped.length;
    } else if (char === '[') {
      return null;
    }
    items.push(char);
    i += length;
    // A range `a-z` (a `-` before `]` is a literal dash).
    if (pattern[i] === '-' && pattern[i + 1] !== ']' && pattern[i + 1] !== undefined) {
      let end = pattern[i + 1] ?? '';
      let endLength = 1;
      if (end === '\\') {
        const escaped = escapedChar(pattern, i + 1);
        if (escaped === null) {
          return null;
        }
        end = escaped.char;
        endLength = escaped.length;
      }
      const from = char.codePointAt(0) ?? 0;
      const to = end.codePointAt(0) ?? 0;
      if (to < from || to - from > MAX_CLASS) {
        return null;
      }
      for (let code = from; code <= to; code += 1) {
        items.push(String.fromCodePoint(code));
      }
      i += 1 + endLength;
    }
  }
  if (pattern[i] !== ']') {
    return null;
  }
  for (const item of items) {
    chars.add(item);
  }
  return { chars, end: i + 1 };
}

/** Reads a regex made of single characters and classes with quantifiers, in alternatives. */
export function parseRegexPattern(pattern: string, flags: string): PatternInfo | null {
  if (flags.includes('v')) {
    return null;
  }
  const ignoreCase = flags.includes('i');
  const alternatives: Atom[][] = [[]];
  const anchored: boolean[] = [false];
  let i = 0;
  while (i < pattern.length) {
    const char = pattern[i] ?? '';
    const current = alternatives.at(-1) ?? [];
    if (char === '|') {
      alternatives.push([]);
      anchored.push(false);
      i += 1;
      continue;
    }
    if (char === '^' || char === '$') {
      anchored[anchored.length - 1] = true;
      i += 1;
      continue;
    }
    if ('().*+?{}'.includes(char)) {
      // Groups, lookarounds, `.` and stray quantifiers are not read.
      return null;
    }
    let chars: Set<string>;
    if (char === '[') {
      const parsed = parseClass(pattern, i);
      if (parsed === null) {
        return null;
      }
      chars = parsed.chars;
      i = parsed.end;
    } else if (char === '\\') {
      const escaped = escapedChar(pattern, i);
      if (escaped === null) {
        return null;
      }
      chars = new Set([escaped.char]);
      i += escaped.length;
    } else {
      chars = new Set([char]);
      i += 1;
    }
    let min = 1;
    const quantifier = /^(?:[?*+]|\{(\d+)(?:,\d*)?\})\??/u.exec(pattern.slice(i));
    if (quantifier !== null) {
      const head = quantifier[0][0];
      min = head === '?' || head === '*' ? 0 : head === '+' ? 1 : Number(quantifier[1] ?? '1');
      i += quantifier[0].length;
    }
    current.push({ chars: ignoreCase ? withCase(chars) : chars, min });
  }
  const matchable = new Set<string>();
  const covers = new Set<string>();
  let matchesEmpty = false;
  alternatives.forEach((atoms, index) => {
    for (const atom of atoms) {
      for (const char of atom.chars) {
        matchable.add(char);
      }
    }
    const required = atoms.filter((atom) => atom.min > 0);
    if (required.length === 0) {
      matchesEmpty = true;
    } else if (required.length === 1 && required[0]?.min === 1 && anchored[index] !== true) {
      // The alternative matches the character alone, so a global replace
      // consumes every occurrence of it.
      for (const char of required[0].chars) {
        covers.add(char);
      }
    }
  });
  // A pattern that can match the empty string may step over a character.
  return { matchable, covers: matchesEmpty ? new Set() : covers };
}

/** True when a replacement written in place of these characters can change a character reference. */
function touchesReferences(chars: ReadonlySet<string> | null): boolean {
  return chars === null || [...chars].some((char) => /[\da-z&#;]/iu.test(char));
}

/** True when a replacement string uses `$&`, `$1`, `` $` ``, `$'` or `$<name>`, which put the match back. */
function substitutes(replacement: string): boolean {
  for (let i = 0; i < replacement.length; i += 1) {
    if (replacement[i] === '$') {
      const next = replacement[i + 1] ?? '';
      if (next === '$') {
        i += 1;
      } else if (/[&`'<\d]/u.test(next)) {
        return true;
      }
    }
  }
  return false;
}

/* ---------------------------------------------------------------------------
 * The judge
 * ------------------------------------------------------------------------ */

type Replacement =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'map'; readonly keys: ReadonlySet<string> }
  | { readonly kind: 'charcode' }
  | { readonly kind: 'unknown' };

export class HtmlSafety {
  /** Local bindings of imported or required modules. */
  readonly bindings: Map<TSESLint.Scope.Variable, ModuleBinding> = new Map();
  /** DOMPurify instances made from the dompurify factory (`DOMPurify(window)`). */
  readonly purifiers: Set<TSESLint.Scope.Variable> = new Set();
  /** DOMPurify bindings given a config or hooks that switch protection off. */
  readonly weakenedPurifiers: Set<TSESLint.Scope.Variable> = new Set();
  /**
   * Modules whose shared state may switch protection off for every import of
   * them: a `setConfig` on the isomorphic-dompurify singleton, a write to
   * `sanitizeHtml.defaults` or `xss.whiteList`.
   */
  readonly weakenedModules: Set<string> = new Set();
  private readonly reactActive = new Set<TSESTree.Node>();
  private readonly reactCache = new Map<TSESTree.Node, boolean>();
  private globalUses: GlobalObjectUses | null = null;
  private readonly intact = new Map<string, boolean>();
  private facts: FileFacts | null = null;
  private readonly outsideResults = new Map<Variable | TSESTree.Node, boolean>();

  constructor(
    readonly sourceCode: SourceCode,
    private readonly options: HtmlSafetyOptions,
  ) {}

  variableOf(node: TSESTree.Identifier): Variable | null {
    return findVariable(this.sourceCode.getScope(node), node);
  }

  /*
   * `proof` below: a read a `with` object may hide (see `withMayShadow`) is
   * not the binding it names, so a proof refuses it. Finding a sink, a
   * template or a decoder passes `proof: false`, where refusing the read
   * would hide a finding instead of a proof.
   */

  /** True when `node` names the global `name`, not a local binding (or, with `proof`, a `with` object) that hides it. */
  isGlobal(node: TSESTree.Node, name: string, proof = true): boolean {
    if (node.type !== AST_NODE_TYPES.Identifier || node.name !== name) {
      return false;
    }
    const variable = this.variableOf(node);
    return (variable === null || variable.defs.length === 0) && !(proof && withMayShadow(node, variable));
  }

  /** The initializer of the single `const` declaration of `node`, else null. */
  constInit(node: TSESTree.Identifier, proof = true): TSESTree.Expression | null {
    const variable = this.variableOf(node);
    const def = variable?.defs[0];
    if (
      variable?.defs.length !== 1 ||
      def?.type !== 'Variable' ||
      def.parent.kind !== 'const' ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init === null ||
      (proof && withMayShadow(node, variable))
    ) {
      return null;
    }
    return def.node.init;
  }

  /** The function an identifier or inline expression names, when it is in this file and never reassigned. */
  functionOf(node: TSESTree.Node): FunctionNode | null {
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.ArrowFunctionExpression || inner.type === AST_NODE_TYPES.FunctionExpression) {
      return inner;
    }
    if (inner.type !== AST_NODE_TYPES.Identifier) {
      return null;
    }
    const init = this.constInit(inner);
    if (init !== null) {
      const fn = unwrap(init);
      return fn.type === AST_NODE_TYPES.ArrowFunctionExpression || fn.type === AST_NODE_TYPES.FunctionExpression
        ? fn
        : null;
    }
    const variable = this.variableOf(inner);
    const def = variable?.defs[0];
    if (
      variable?.defs.length === 1 &&
      def?.type === 'FunctionName' &&
      def.node.type === AST_NODE_TYPES.FunctionDeclaration &&
      variable.references.every((reference) => !reference.isWrite()) &&
      !withMayShadow(inner, variable)
    ) {
      return def.node;
    }
    return null;
  }

  /* ---- encoders ------------------------------------------------------ */

  private moduleOf(identifier: TSESTree.Node, proof = true): ModuleBinding | null {
    const inner = unwrap(identifier);
    if (inner.type !== AST_NODE_TYPES.Identifier) {
      return null;
    }
    const variable = this.variableOf(inner);
    if (
      variable === null ||
      variable.references.some((reference) => reference.isWrite() && !reference.init) ||
      (proof && withMayShadow(inner, variable))
    ) {
      return null;
    }
    return this.bindings.get(variable) ?? null;
  }

  private specOf(binding: ModuleBinding): ModuleSpec | null {
    return MODULES[binding.module] ?? null;
  }

  /**
   * True when `node` (a callee or template tag) is an import of an escaping
   * module, or common-tags `safeHtml`, which escapes what it is given.
   */
  isEscapingModule(node: TSESTree.Node): boolean {
    let inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.MemberExpression) {
      inner = unwrap(inner.object);
    }
    const binding = this.moduleOf(inner);
    return (
      binding !== null &&
      (this.specOf(binding) !== null || (binding.module === 'common-tags' && binding.imported === 'safeHtml'))
    );
  }

  /** True when `node` is a DOMPurify instance: a factory call, or a binding to one. */
  private isPurifier(node: TSESTree.Node): boolean {
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.Identifier) {
      const variable = this.variableOf(inner);
      return variable !== null && this.purifiers.has(variable) && !this.weakenedPurifiers.has(variable);
    }
    return inner.type === AST_NODE_TYPES.CallExpression && this.isPurifierFactory(inner.callee);
  }

  /** True when `node` is the dompurify default export (or namespace), which makes instances. */
  isPurifierFactory(node: TSESTree.Node): boolean {
    const binding = this.moduleOf(node);
    return binding?.module === 'dompurify' && (binding.imported === '*' || binding.imported === 'default');
  }

  private isWeakened(node: TSESTree.Node): boolean {
    const inner = unwrap(node);
    if (inner.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const variable = this.variableOf(inner);
    return variable !== null && this.weakenedPurifiers.has(variable);
  }

  /** The encoder a call invokes, before its options are checked. */
  encoderOf(call: TSESTree.CallExpression): Encoder | null {
    const callee = unwrap(call.callee);
    if (callee.type === AST_NODE_TYPES.Identifier) {
      const binding = this.moduleOf(callee);
      if (binding !== null) {
        if (this.weakenedModules.has(binding.module)) {
          return null;
        }
        const spec = this.specOf(binding);
        if (spec === null) {
          return this.options.sanitizerNames.has(callee.name) && !this.changedHere(callee, []) ? { encoding: 'escape-quot' } : null;
        }
        if (binding.imported === '*' || binding.imported === 'default') {
          return spec.callable ?? null;
        }
        return spec.named[binding.imported] ?? null;
      }
      const global = GLOBAL_ENCODERS[callee.name];
      if (global !== undefined && this.isGlobal(callee, callee.name)) {
        return { encoding: global };
      }
      // A configured name is trusted only for a binding this file cannot see
      // into (imported above, or not declared here). A function declared in
      // this file is judged by its body alone, so a broken `escapeHtml` with
      // a trusted name still fails; any other local binding proves nothing.
      if ((this.variableOf(callee)?.defs.length ?? 0) > 0) {
        return null;
      }
      return this.options.sanitizerNames.has(callee.name) && !this.changedHere(callee, []) ? { encoding: 'escape-quot' } : null;
    }
    if (callee.type !== AST_NODE_TYPES.MemberExpression) {
      return null;
    }
    const method = propertyName(callee);
    if (method === null) {
      return null;
    }
    const object = unwrap(callee.object);
    const binding = this.moduleOf(object);
    if (binding !== null && (binding.imported === '*' || binding.imported === 'default')) {
      const spec = this.specOf(binding);
      const encoder = spec?.named[method];
      if (encoder !== undefined) {
        return (encoder === DOMPURIFY && this.isWeakened(object)) || this.weakenedModules.has(binding.module)
          ? null
          : encoder;
      }
    }
    if (method === 'sanitize' && this.isPurifier(object)) {
      return DOMPURIFY;
    }
    if (object.type === AST_NODE_TYPES.Identifier || object.type === AST_NODE_TYPES.MemberExpression) {
      const text = `${squash(this.sourceCode.getText(object))}.${method}`;
      if (this.options.sanitizerTexts.has(text) && !this.declaredHere(object)) {
        const path = [method];
        let root: TSESTree.Node = object;
        while (root.type === AST_NODE_TYPES.MemberExpression) {
          path.unshift(propertyName(root) ?? '');
          root = unwrap(root.object);
        }
        return root.type === AST_NODE_TYPES.Identifier && this.changedHere(root, path) ? null : { encoding: 'escape-quot' };
      }
    }
    return null;
  }

  /**
   * True when this file may replace what a configured sanitizer name points
   * at. The object is followed by binding: the name it starts from, every
   * alias of it (`const u = utils`, a destructured member on the way, the
   * parameter of a function of this file it is passed to) and, for a name the
   * file does not declare, the global object (`globalThis.utils`, also
   * through an alias of the global object). Trust ends on:
   *
   *  - a write to the name, to an alias or to a member on the way to the
   *    callee (assignment, update, `delete`, a destructuring or loop target);
   *  - `Object.assign` / `Object.defineProperty` / `Reflect.set` and the like
   *    with one of them as the target;
   *  - a reach for the prototype of one of them (`__proto__`, `constructor`,
   *    `Object.getPrototypeOf`), and a member read under a key computed at
   *    run time unless it is only called;
   *  - one of them going anywhere `handedOn` does not list as a read.
   */
  private changedHere(root: TSESTree.Identifier, path: readonly string[]): boolean {
    const variable = this.variableOf(root);
    const declared = variable !== null && variable.defs.length > 0;
    const references = declared ? variable.references : this.globalReferences(root.name);
    if (references.some((reference) => reference.isWrite() && !reference.init)) {
      return true;
    }
    const starts: TSESTree.Node[] = references.filter((reference) => !reference.init).map((reference) => reference.identifier);
    if (!declared) {
      const uses = this.globalObjectUses();
      if (!uses.read) {
        return true;
      }
      starts.push(...uses.members.filter((member) => member.name === null || member.name === root.name).map((member) => member.node));
    }
    const seen: SeenAliases = new Map();
    return (
      starts.some((start) => this.pathChanged(start, path, seen)) ||
      (declared && this.sameModuleAliases(variable, path).some((alias) => this.bindingChanged(alias.variable, alias.path, seen)))
    );
  }

  /**
   * The other bindings of the module `variable` is imported or required from
   * (`import u2 from './utils'` beside `import utils from './utils'`), each
   * with the member path that reaches the same callee through it. A default
   * import and a namespace or whole `require` may be one object or the
   * namespace around it, so both paths are walked.
   */
  private sameModuleAliases(variable: Variable, path: readonly string[]): { variable: Variable; path: readonly string[] }[] {
    const own = this.bindings.get(variable);
    if (own === undefined) {
      return [];
    }
    const whole = (binding: ModuleBinding): boolean => binding.imported === '*' || binding.imported === 'default';
    const aliases: { variable: Variable; path: readonly string[] }[] = [];
    for (const [other, binding] of this.bindings) {
      if (other === variable || binding.module !== own.module) {
        continue;
      }
      if (binding.imported === own.imported) {
        aliases.push({ variable: other, path });
      } else if (whole(binding)) {
        // `ns.utils` for a named import, `ns.default` for a default one, or the same object.
        aliases.push({ variable: other, path: [own.imported, ...path] });
        if (whole(own)) {
          aliases.push({ variable: other, path });
        }
      } else if (whole(own) && binding.imported === path[0]) {
        // `import { html } from './utils'` beside `utils.html.escape`.
        aliases.push({ variable: other, path: path.slice(1) });
      }
    }
    return aliases;
  }

  /** True when a binding that holds the object is written, or `rest` is changed through one of its references. */
  private bindingChanged(alias: Variable, rest: readonly string[], seen: SeenAliases): boolean {
    // Walked once per rest of the path: the same binding may hold the object and a member of it.
    const walked = seen.get(alias) ?? new Set<string>();
    const key = rest.join('.');
    if (walked.has(key)) {
      return false;
    }
    seen.set(alias, walked.add(key));
    return alias.references.some(
      (reference) => (reference.isWrite() && !reference.init) || (!reference.init && this.pathChanged(reference.identifier, rest, seen)),
    );
  }

  /** The references to a global name the file does not declare. */
  private globalReferences(name: string): readonly TSESLint.Scope.Reference[] {
    const global = this.sourceCode.scopeManager?.globalScope;
    if (global === null || global === undefined) {
      return [];
    }
    const variable = global.set.get(name);
    if (variable !== undefined && variable.defs.length > 0) {
      return [];
    }
    return [...(variable?.references ?? []), ...global.through.filter((reference) => reference.identifier.name === name)];
  }

  /**
   * How the file uses the global object (`globalThis`, `window`, `self`,
   * `global`): the members it reads or writes on it, also through an alias
   * (`const g = globalThis`) or `globalThis.window`. `read` is false when one
   * use is none of those and not a plain test (`typeof window`, a comparison),
   * so the global object may go where its members are changed unseen.
   */
  private globalObjectUses(): GlobalObjectUses {
    if (this.globalUses !== null) {
      return this.globalUses;
    }
    const members: GlobalMember[] = [];
    const seen = new Set<Variable>();
    let read = true;
    const visit = (node: TSESTree.Node, depth: number): void => {
      const holder = outerOf(node);
      const parent = holder.parent;
      if (parent === undefined || depth > MAX_DEPTH || isWriteTarget(holder) || isObjectWrite(holder)) {
        read = false;
        return;
      }
      switch (parent.type) {
        case AST_NODE_TYPES.MemberExpression: {
          if (parent.object !== holder) {
            read = false;
            return;
          }
          const name = propertyName(parent);
          if (name !== null && GLOBAL_OBJECTS.includes(name)) {
            visit(parent, depth + 1);
          } else {
            members.push({ name, node: parent });
          }
          return;
        }
        case AST_NODE_TYPES.VariableDeclarator: {
          const alias = parent.init === holder && parent.id.type === AST_NODE_TYPES.Identifier ? this.variableOf(parent.id) : null;
          if (alias === null) {
            read = false;
            return;
          }
          if (seen.has(alias)) {
            return;
          }
          seen.add(alias);
          for (const reference of alias.references) {
            if (reference.init === true) {
              continue;
            }
            if (reference.isWrite()) {
              read = false;
              return;
            }
            visit(reference.identifier, depth + 1);
          }
          return;
        }
        // `globalThis || window`, `c ? window : global`: the global object wherever the result goes.
        case AST_NODE_TYPES.LogicalExpression:
          visit(parent, depth + 1);
          return;
        case AST_NODE_TYPES.ConditionalExpression:
          if (parent.test !== holder) {
            visit(parent, depth + 1);
          }
          return;
        case AST_NODE_TYPES.UnaryExpression:
          read &&= PLAIN_TESTS.has(parent.operator);
          return;
        case AST_NODE_TYPES.BinaryExpression:
          read &&= PLAIN_COMPARISONS.has(parent.operator);
          return;
        case AST_NODE_TYPES.IfStatement:
          read &&= parent.test === holder;
          return;
        case AST_NODE_TYPES.ExpressionStatement:
          return;
        default:
          read = false;
      }
    };
    for (const name of GLOBAL_OBJECTS) {
      for (const reference of this.globalReferences(name)) {
        if (reference.isWrite()) {
          read = false;
        } else {
          visit(reference.identifier, 0);
        }
      }
    }
    // `this` outside every function, `Function('return this')()` and `eval` reach the global object unnamed.
    const facts = this.fileFacts();
    this.globalUses = { members, read: read && !facts.outerThis && !facts.dynamicCode };
    return this.globalUses;
  }

  /**
   * True when the file leaves the global `name` (`console`, `Object`,
   * `Reflect`) as it is, as far as its own code shows: every reference to it
   * reads a member under a fixed key (or calls it, or tests its type), and the
   * global object is not used to reach it. Otherwise a method of it may have
   * been replaced (`console.log = patch`), and a call of one proves nothing.
   */
  private globalIntact(name: string): boolean {
    const known = this.intact.get(name);
    if (known !== undefined) {
      return known;
    }
    const uses = this.globalObjectUses();
    const whole =
      uses.read &&
      !uses.members.some((member) => member.name === null || member.name === name) &&
      // No member of that name is read on any object (`this.console`, `host.console`), and the
      // module of that name, which is the same object, is not loaded.
      !this.fileFacts().accesses.some((access) => access.name === name) &&
      !this.fileFacts().loadsUnknown &&
      !this.fileFacts().loaded.has(name) &&
      !this.fileFacts().loaded.has(`node:${name}`) &&
      this.globalReferences(name).every((reference) => {
        const holder = outerOf(reference.identifier);
        const parent = holder.parent;
        if (reference.isWrite() || parent === undefined) {
          return false;
        }
        if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === holder) {
          const key = propertyName(parent);
          return key !== null && !PROTOTYPE_KEYS.has(key) && !isWriteTarget(parent) && !isObjectWrite(parent);
        }
        if ((parent.type === AST_NODE_TYPES.CallExpression || parent.type === AST_NODE_TYPES.NewExpression) && parent.callee === holder) {
          return true;
        }
        return parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'typeof';
      });
    this.intact.set(name, whole);
    return whole;
  }

  /**
   * True when the member path read from `start` is written, its prototype is
   * reached, or `start` or a member on the way goes somewhere that is not a
   * read (`handedOn`).
   */
  private pathChanged(start: TSESTree.Node, path: readonly string[], seen: SeenAliases, membersOnly = false): boolean {
    let node = start;
    for (let index = 0; ; index += 1) {
      const holder = outerOf(node);
      if (isWriteTarget(holder) || isObjectWrite(holder)) {
        return true;
      }
      if (index >= path.length) {
        return false;
      }
      const parent = holder.parent;
      if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === holder) {
        const name = propertyName(parent);
        if (name === null) {
          // A key computed at run time may name the member on the way, another member or the prototype.
          return this.looselyChanged(parent);
        }
        if (PROTOTYPE_KEYS.has(name)) {
          return true;
        }
        if (name !== path[index]) {
          return false;
        }
        node = parent;
        continue;
      }
      // `membersOnly`: the object, or a member on the way, used as a value at all is not a read.
      return membersOnly || this.handedOn(holder, path.slice(index), seen);
    }
  }

  /**
   * For an object that may be one on the way to the callee or its prototype
   * (`utils[k]`): true unless it and every member read from it is only
   * called, tested or compared. A write below it, or it going anywhere else,
   * may change the callee.
   */
  private looselyChanged(start: TSESTree.Node): boolean {
    let node = start;
    for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
      const holder = outerOf(node);
      const parent = holder.parent;
      if (parent === undefined || isWriteTarget(holder) || isObjectWrite(holder)) {
        return true;
      }
      switch (parent.type) {
        case AST_NODE_TYPES.MemberExpression: {
          const name = parent.object === holder ? propertyName(parent) : null;
          if (name === null || PROTOTYPE_KEYS.has(name)) {
            return true;
          }
          node = parent;
          continue;
        }
        case AST_NODE_TYPES.ChainExpression:
          node = parent;
          continue;
        case AST_NODE_TYPES.CallExpression:
          return parent.callee !== holder;
        case AST_NODE_TYPES.UnaryExpression:
          return !PLAIN_TESTS.has(parent.operator);
        case AST_NODE_TYPES.BinaryExpression:
          return !PLAIN_COMPARISONS.has(parent.operator);
        case AST_NODE_TYPES.IfStatement:
          return parent.test !== holder;
        case AST_NODE_TYPES.ExpressionStatement:
          return false;
        default:
          return true;
      }
    }
    return true;
  }

  /**
   * True when an object a sanitizer is read from goes somewhere it may be
   * changed. These uses are reads, and everything else counts as handing it on:
   *
   *  - a call of it, a test or comparison of it, an untagged template, `await`
   *    and `||` / `?:` (judged by where their result goes);
   *  - an alias (`const u = utils`), followed with the rest of the path;
   *  - a destructuring declaration (`const { escapeHtml: e } = utils`): a
   *    member bound on the way is followed as an alias (`patternChanged`);
   *  - an argument of `console.*`, or of an `Object.*` / `Reflect.*` method
   *    that only reads (a copy or `Object.values` shares a nested object, so
   *    those read only when the callee is a direct member), while the file
   *    leaves those globals alone (`globalIntact`);
   *  - an argument of a function of this file, whose parameter is followed
   *    as an alias (`passedOn`);
   *  - an export (`export { utils }`, `export default utils`): other modules
   *    reach the object without it, and what they do is not read;
   *  - a store in a property (`app.locals.utils = utils`, `module.exports =
   *    { utils }`) this file never reads back (`storedUnread`).
   */
  private handedOn(node: TSESTree.Node, rest: readonly string[], seen: SeenAliases): boolean {
    const parent = node.parent;
    if (parent === undefined) {
      return true;
    }
    switch (parent.type) {
      case AST_NODE_TYPES.CallExpression:
        return parent.callee !== node && this.passedOn(parent, node, rest, seen);
      case AST_NODE_TYPES.NewExpression:
        return parent.callee !== node;
      case AST_NODE_TYPES.VariableDeclarator: {
        if (parent.init !== node) {
          return true;
        }
        if (parent.id.type === AST_NODE_TYPES.ObjectPattern) {
          return this.patternChanged(parent.id, rest, seen);
        }
        return parent.id.type !== AST_NODE_TYPES.Identifier || this.aliasChanged(parent.id, rest, seen);
      }
      case AST_NODE_TYPES.UnaryExpression:
        return parent.operator === 'delete';
      // `utils || fallback`, `c ? utils : other` and `await utils` may be the object itself: the
      // result is walked as the object, so a write to it or through it counts.
      case AST_NODE_TYPES.LogicalExpression:
      case AST_NODE_TYPES.AwaitExpression:
        return this.pathChanged(parent, rest, seen);
      case AST_NODE_TYPES.ConditionalExpression:
        return parent.test !== node && this.pathChanged(parent, rest, seen);
      case AST_NODE_TYPES.SequenceExpression:
        return parent.expressions.at(-1) === node && this.pathChanged(parent, rest, seen);
      case AST_NODE_TYPES.BinaryExpression:
      case AST_NODE_TYPES.ExpressionStatement:
      case AST_NODE_TYPES.IfStatement:
        return false;
      case AST_NODE_TYPES.TemplateLiteral:
        // A tag receives the object itself.
        return parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression;
      case AST_NODE_TYPES.ExportSpecifier:
      case AST_NODE_TYPES.ExportDefaultDeclaration: {
        // An export this file may import back and write through is not a read.
        const facts = this.fileFacts();
        return facts.selfLoad || facts.importWrites || facts.dynamicImport;
      }
      case AST_NODE_TYPES.AssignmentExpression:
      case AST_NODE_TYPES.Property:
        return !this.storedUnread(node);
      default:
        return true;
    }
  }

  /** True when a binding that holds the object (an alias, a parameter) is written, or `rest` is changed through it. */
  private aliasChanged(id: TSESTree.Identifier, rest: readonly string[], seen: SeenAliases): boolean {
    const alias = this.variableOf(id);
    return alias === null || this.bindingChanged(alias, rest, seen);
  }

  /**
   * For `const { ... } = object`: true unless every property is a read. A
   * property under another fixed key binds another member, and the callee
   * itself (`{ escapeHtml: e }`) binds a function, which changes nothing. A
   * member on the way (`{ html }` for `utils.html.escape`) is an alias,
   * followed with the rest of the path. A rest element, a key computed at run
   * time and `__proto__` / `constructor` may bind the object, a copy that
   * shares its members or its prototype.
   */
  private patternChanged(pattern: TSESTree.ObjectPattern, rest: readonly string[], seen: SeenAliases): boolean {
    return pattern.properties.some((property) => {
      const key = property.type === AST_NODE_TYPES.Property ? propertyKey(property) : null;
      if (property.type !== AST_NODE_TYPES.Property || key === null || PROTOTYPE_KEYS.has(key)) {
        return true;
      }
      if (key !== rest[0] || rest.length === 1) {
        return false;
      }
      const target = property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
      if (target.type === AST_NODE_TYPES.ObjectPattern) {
        return this.patternChanged(target, rest.slice(1), seen);
      }
      return target.type !== AST_NODE_TYPES.Identifier || this.aliasChanged(target, rest.slice(1), seen);
    });
  }

  /**
   * For the object as an argument of `call`: true unless the call only reads
   * it. `console.*` reads; so do the `Object.*` / `Reflect.*` methods in
   * `OBJECT_READS` / `REFLECT_READS`, those in `SHARING_READS` only while the
   * callee is a direct member of the object (their result shares a nested
   * one). `Object.freeze`, `seal` and `preventExtensions` return the object,
   * so their call is walked as the object. A function of this file is read
   * through its parameter, which holds the object, when every parameter is a
   * plain name (no rest, default or pattern), the call spreads nothing, the
   * function does not read `arguments`, a parameter takes the argument (or
   * the function is an arrow, which has no `arguments`), and the file has no
   * `eval`, `Function` or `with`. A spread before the argument, a function
   * from elsewhere, `new` and any other method (`Reflect.apply`,
   * `fn.call(utils)`) are not known to read.
   */
  private passedOn(call: TSESTree.CallExpression, node: TSESTree.Node, rest: readonly string[], seen: SeenAliases): boolean {
    const index = call.arguments.indexOf(node as TSESTree.CallExpressionArgument);
    if (index === -1 || call.arguments.slice(0, index).some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
      return true;
    }
    const callee = unwrap(call.callee);
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const owner = unwrap(callee.object);
      const method = propertyName(callee);
      if (owner.type !== AST_NODE_TYPES.Identifier || method === null || !this.isGlobal(owner, owner.name) || !this.globalIntact(owner.name)) {
        return true;
      }
      if (owner.name === 'console') {
        return false;
      }
      if (owner.name === 'Object' && index === 0 && RETURNS_ARGUMENT.has(method)) {
        // `Object.freeze(utils)` is `utils`: the call is walked as the object.
        return this.pathChanged(call, rest, seen);
      }
      const reads = owner.name === 'Object' ? OBJECT_READS : owner.name === 'Reflect' ? REFLECT_READS : null;
      return reads?.has(method) !== true || (SHARING_READS.has(method) && rest.length > 1);
    }
    const fn = this.functionOf(callee);
    if (
      fn === null ||
      this.fileFacts().dynamicCode ||
      call.arguments.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement) ||
      fn.params.some((parameter) => parameter.type !== AST_NODE_TYPES.Identifier) ||
      this.readsArguments(fn)
    ) {
      return true;
    }
    const param = fn.params[index];
    if (param === undefined || param.type !== AST_NODE_TYPES.Identifier) {
      // Past the last parameter only `arguments` holds it, which an arrow function does not have.
      return fn.type !== AST_NODE_TYPES.ArrowFunctionExpression;
    }
    // In the function, the parameter may only be read by a member (`u.version`, `u.escapeHtml(x)`):
    // an alias, a store, a return, a closure that keeps it or a call given it is not followed.
    const holder = this.variableOf(param);
    const key = `(${rest.join('.')})`;
    const walked = holder === null ? null : (seen.get(holder) ?? new Set<string>());
    if (holder === null || walked === null) {
      return true;
    }
    if (walked.has(key)) {
      return false;
    }
    seen.set(holder, walked.add(key));
    return holder.references.some((reference) => reference.isWrite() || this.pathChanged(reference.identifier, rest, seen, true));
  }

  /** True when the function reads `arguments`, which holds every argument whatever its parameters are. */
  private readsArguments(fn: FunctionNode): boolean {
    if (fn.type === AST_NODE_TYPES.ArrowFunctionExpression) {
      return false;
    }
    const scope = this.sourceCode.scopeManager?.acquire(fn);
    const args = scope?.set.get('arguments');
    return scope === null || scope === undefined || (args !== undefined && args.references.length > 0);
  }

  /**
   * True when `node`, the object, is only stored where this file never reads
   * it back: the right side of `target.key = node`, directly or as a property
   * value of the object literal assigned (`module.exports = { utils }`).
   *
   * The store adds one way to reach the object: the target's path. It is
   * unread when the name the target starts from is one this file cannot reach
   * another way (an import, a `const` bound to a call's result, a name the
   * file does not declare) and every other reference to that name reads
   * another member (`app.get(...)` beside `app.locals.utils = utils`), is an
   * export, or stores the name itself unread. As a second check by spelling,
   * no other member read or destructuring key in the file may use a name the
   * object was stored under (the slot, a key of the literal) or a key computed
   * at run time, and `this` may only be read by a fixed key. Anything else (a
   * store that is not a statement of its own, a target on `this`, a holder
   * that is aliased or passed on) is not known to be unread.
   */
  private storedUnread(node: TSESTree.Node, depth = 0): boolean {
    let value = node;
    /** The names the object can be read back under: the keys of the literal, then the slot. */
    const names: string[] = [];
    // `{ utils }`, `{ helpers: { utils } }`: the literal is what is stored.
    for (;;) {
      const property: TSESTree.Node | undefined = value.parent;
      if (
        property?.type !== AST_NODE_TYPES.Property ||
        property.value !== value ||
        property.kind !== 'init' ||
        property.parent.type !== AST_NODE_TYPES.ObjectExpression
      ) {
        break;
      }
      const key = propertyKey(property);
      if (key === null || PROTOTYPE_KEYS.has(key)) {
        return false;
      }
      names.push(key);
      value = outerOf(property.parent);
    }
    const assignment = value.parent;
    // A statement of its own: the value of `a.x = b.y = utils` goes on to another slot.
    if (
      depth > 2 ||
      assignment?.type !== AST_NODE_TYPES.AssignmentExpression ||
      assignment.operator !== '=' ||
      assignment.right !== value ||
      assignment.left.type !== AST_NODE_TYPES.MemberExpression ||
      assignment.parent.type !== AST_NODE_TYPES.ExpressionStatement
    ) {
      return false;
    }
    const target = assignment.left;
    const slot = memberChain(target);
    const facts = this.fileFacts();
    // A file that enumerates or reflects on any object, or runs code from text, may read the
    // slot back without naming it; a parameter stored is known to the callers under their names.
    if (slot === null || facts.enumerates || facts.dynamicCode || this.rootedAtParameter(node)) {
      return false;
    }
    // CommonJS: `exports` and `module.exports` name one object.
    const found = this.variableOf(slot.root);
    const holder = found !== null && found.defs.length > 0 ? found : null;
    const routes: { readonly references: readonly TSESLint.Scope.Reference[]; readonly keys: readonly string[] }[] = [];
    if (holder !== null) {
      if (!this.freshHolder(holder)) {
        return false;
      }
      routes.push({ references: holder.references, keys: slot.keys });
    } else {
      // A name the file does not declare is a member of the global object too.
      const uses = this.globalObjectUses();
      const name = slot.root.name;
      if (!uses.read || uses.members.some((member) => member.name === null || member.name === name || CJS_NAMES.has(member.name))) {
        return false;
      }
      if (!CJS_NAMES.has(name)) {
        routes.push({ references: this.globalReferences(name), keys: slot.keys });
      } else {
        // CommonJS: `exports` and `module.exports` name one object, which a `require` of this
        // file, `require.main`, `require.cache` and `module.children` reach as well.
        if ((name === 'module' && slot.keys[0] !== 'exports') || facts.selfLoad || facts.moduleRegistry) {
          return false;
        }
        // `process.mainModule.exports` and the like name the export object on another object.
        names.push('exports');
        const keys = name === 'module' ? slot.keys.slice(1) : slot.keys;
        routes.push({ references: this.globalReferences('module'), keys: ['exports', ...keys] });
        routes.push({ references: this.globalReferences('exports'), keys });
      }
    }
    for (const route of routes) {
      for (const reference of route.references) {
        if (reference.init === true) {
          continue;
        }
        if (reference.isWrite() || !this.readsBeside(reference.identifier, route.keys, target, depth)) {
          return false;
        }
      }
    }
    // No member named like a key on the way to the slot may be read on any other object: the
    // holder may be reached there (`req.app.locals`, `this.locals`) and handed on whole.
    names.push(...slot.keys);
    const own = new Set<TSESTree.Node>();
    for (let part: TSESTree.Node = target; part.type === AST_NODE_TYPES.MemberExpression; part = unwrap(part.object)) {
      own.add(part);
    }
    return !facts.accesses.some((access) => !own.has(access.node) && (access.name === null || names.includes(access.name)));
  }

  /** True when the value read at `node` starts from a parameter, directly or through a member read. */
  private rootedAtParameter(node: TSESTree.Node): boolean {
    let root = unwrap(node);
    while (root.type === AST_NODE_TYPES.MemberExpression) {
      root = unwrap(root.object);
    }
    if (root.type !== AST_NODE_TYPES.Identifier) {
      return true;
    }
    return this.variableOf(root)?.defs.some((def) => def.type === 'Parameter') === true;
  }

  /**
   * True when a reference to a name an object was stored under (`app` for
   * `app.locals.utils = ...`) does not reach the slot `keys`: it is the store
   * itself, it reads a member under another fixed key somewhere on the way, or
   * it is the bare name exported or stored unread in turn.
   */
  private readsBeside(reference: TSESTree.Node, keys: readonly string[], target: TSESTree.Node, depth: number): boolean {
    let node = reference;
    for (let index = 0; ; index += 1) {
      const holder = outerOf(node);
      const parent = holder.parent;
      if (holder === target) {
        return true;
      }
      if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== holder) {
        if (index > 0 || parent === undefined) {
          // The holder of the slot, or a part of its path, read whole.
          return false;
        }
        return (
          parent.type === AST_NODE_TYPES.ExportSpecifier ||
          parent.type === AST_NODE_TYPES.ExportDefaultDeclaration ||
          (parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'typeof') ||
          (parent.type === AST_NODE_TYPES.BinaryExpression && PLAIN_COMPARISONS.has(parent.operator)) ||
          ((parent.type === AST_NODE_TYPES.AssignmentExpression || parent.type === AST_NODE_TYPES.Property) &&
            this.storedUnread(holder, depth + 1))
        );
      }
      const name = propertyName(parent);
      if (name === null || PROTOTYPE_KEYS.has(name) || index >= keys.length) {
        return false;
      }
      if (name !== keys[index]) {
        return true;
      }
      node = parent;
    }
  }

  /**
   * True for a binding that names an object this file cannot reach under
   * another name: an import, or a `const` bound to the result of a call
   * (`const app = express()`). A parameter, an alias of another binding or a
   * member read may be known to the file some other way.
   */
  private freshHolder(variable: Variable): boolean {
    const def = variable.defs[0];
    if (variable.defs.length !== 1 || def === undefined) {
      return false;
    }
    if (def.type === 'ImportBinding') {
      return true;
    }
    if (def.type !== 'Variable' || def.parent.kind !== 'const' || def.node.id.type !== AST_NODE_TYPES.Identifier || def.node.init === null) {
      return false;
    }
    const init = unwrap(def.node.init);
    return init.type === AST_NODE_TYPES.CallExpression || init.type === AST_NODE_TYPES.NewExpression;
  }

  /**
   * What the whole file does that bears on a stored or exported object, read
   * once: every member read and destructuring key by name, and whether the
   * file enumerates or reflects on objects, runs code from text, may load
   * itself, reads the module registry, or writes through an import.
   */
  private fileFacts(): FileFacts {
    if (this.facts !== null) {
      return this.facts;
    }
    const accesses: NamedAccess[] = [];
    const words = new Map<string, number>();
    const texts = new Set<string>();
    const count = (word: string): unknown => words.set(word, (words.get(word) ?? 0) + 1);
    let enumerates = false;
    let selfLoad = false;
    let moduleRegistry = false;
    let withStatement = false;
    let outerThis = false;
    const loaded = new Set<string>();
    let loadsUnknown = false;
    let dynamicImport = false;
    const loads = (source: TSESTree.Node | null | undefined): void => {
      if (source === null || source === undefined) {
        return;
      }
      const specifier = staticString(source);
      if (specifier === null) {
        loadsUnknown = true;
      } else {
        loaded.add(specifier);
      }
      selfLoad ||= specifier === null || loadsFile(specifier, this.options.filename);
    };
    const stack: TSESTree.Node[] = [this.sourceCode.ast];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      count('computed' in node && node.computed && !isLiteral('property' in node ? node.property : 'key' in node ? node.key : node.id) ? '[]' : '');
      switch (node.type) {
        case AST_NODE_TYPES.MemberExpression: {
          // An index written as a number (`items[0]`) is a fixed key too.
          const index = node.computed && node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === 'number';
          const name = index ? String((node.property as TSESTree.NumberLiteral).value) : propertyName(node);
          accesses.push({ name, node });
          const owner = unwrap(node.object);
          const ownerName = owner.type === AST_NODE_TYPES.Identifier ? owner.name : null;
          enumerates ||=
            name === 'Object' ||
            name === 'Reflect' ||
            ((ownerName === 'Object' || ownerName === 'Reflect') && (name === null || ENUMERATING_READS.has(name)) && !copiesLiterals(node));
          moduleRegistry ||= ownerName === 'require' || (ownerName === 'module' && name !== 'exports');
          break;
        }
        case AST_NODE_TYPES.Property:
          if (node.parent.type === AST_NODE_TYPES.ObjectPattern) {
            accesses.push({ name: propertyKey(node), node });
          }
          break;
        case AST_NODE_TYPES.ThisExpression: {
          count('this');
          // `this` read whole (`Object.values(this)`) may be an object that holds the name.
          const user = outerOf(node).parent;
          if (user?.type !== AST_NODE_TYPES.MemberExpression || user.object !== outerOf(node)) {
            accesses.push({ name: null, node });
            count('[]');
          }
          outerThis ||= !insideFunction(node);
          break;
        }
        case AST_NODE_TYPES.ForInStatement:
          enumerates = true;
          break;
        case AST_NODE_TYPES.SpreadElement:
          // `{ ...other }` copies every member of `other`, whatever it is named.
          enumerates ||= node.parent.type === AST_NODE_TYPES.ObjectExpression && unwrap(node.argument).type !== AST_NODE_TYPES.ObjectExpression;
          break;
        case AST_NODE_TYPES.RestElement:
          enumerates ||= node.parent.type === AST_NODE_TYPES.ObjectPattern;
          break;
        case AST_NODE_TYPES.WithStatement:
          withStatement = true;
          break;
        case AST_NODE_TYPES.ImportExpression:
          dynamicImport = true;
          loads(node.source);
          break;
        case AST_NODE_TYPES.ImportDeclaration:
        case AST_NODE_TYPES.ExportAllDeclaration:
        case AST_NODE_TYPES.ExportNamedDeclaration:
          loads(node.source);
          break;
        case AST_NODE_TYPES.CallExpression:
          if (node.callee.type === AST_NODE_TYPES.Identifier && node.callee.name === 'require') {
            loads(node.arguments[0] ?? node);
          }
          break;
        case AST_NODE_TYPES.Identifier:
        case AST_NODE_TYPES.JSXIdentifier:
          count(node.name);
          break;
        case AST_NODE_TYPES.Literal:
        case AST_NODE_TYPES.TemplateLiteral:
          count(moduleWord(staticString(node) ?? ''));
          // A text given to a decorator (`@Controller('search')`) names a route, and the one of an import names a file.
          if (node.parent.type !== AST_NODE_TYPES.ImportDeclaration && node.parent.parent?.type !== AST_NODE_TYPES.Decorator) {
            const parts = node.type === AST_NODE_TYPES.Literal ? [staticString(node)] : node.quasis.map(({ value }) => value.cooked);
            parts.join(' ').split(/[^\w$]+/u).forEach((word) => texts.add(word));
          }
          break;
        case AST_NODE_TYPES.Decorator: {
          const { expression: used } = node;
          const named = used.type === AST_NODE_TYPES.CallExpression ? used.callee.type === AST_NODE_TYPES.Identifier && used.arguments.every(isLiteral) : used.type === AST_NODE_TYPES.Identifier;
          count(named ? '@' : '@()');
          break;
        }
        default:
          break;
      }
      for (const key of this.sourceCode.visitorKeys[node.type] ?? []) {
        const child = (node as unknown as Record<string, unknown>)[key];
        for (const item of Array.isArray(child) ? child : [child]) {
          if (item !== null && typeof item === 'object' && 'type' in item) {
            stack.push(item as TSESTree.Node);
          }
        }
      }
    }
    // `Object`, `Reflect` or `require` used whole (`const O = Object`, `load(require)`) may do any of this unseen.
    const whole = (name: string): boolean =>
      this.globalReferences(name).some((reference) => {
        const holder = outerOf(reference.identifier);
        const parent = holder.parent;
        return !(
          (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === holder) ||
          ((parent?.type === AST_NODE_TYPES.CallExpression || parent?.type === AST_NODE_TYPES.NewExpression) && parent.callee === holder)
        );
      });
    enumerates ||= whole('Object') || whole('Reflect');
    moduleRegistry ||= whole('require');
    const importWrites = [...this.bindings.keys()].some((variable) =>
      variable.references.some((reference) => {
        let node: TSESTree.Node = outerOf(reference.identifier);
        for (;;) {
          if (isWriteTarget(node) || isObjectWrite(node)) {
            return !reference.init;
          }
          const parent: TSESTree.Node | undefined = node.parent;
          if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== node) {
            return false;
          }
          node = outerOf(parent);
        }
      }),
    );
    this.facts = {
      accesses,
      words,
      texts,
      enumerates,
      dynamicCode: withStatement || this.globalReferences('eval').length > 0 || this.globalReferences('Function').length > 0,
      selfLoad,
      moduleRegistry,
      importWrites,
      outerThis,
      loaded,
      loadsUnknown,
      dynamicImport,
    };
    return this.facts;
  }

  /**
   * True when the name a dotted callee starts from is declared in this file
   * other than by an import or a `require`: an object or class the file
   * defines, or a parameter, which a configured name says nothing about.
   */
  private declaredHere(object: TSESTree.Node): boolean {
    let root = object;
    while (root.type === AST_NODE_TYPES.MemberExpression) {
      root = unwrap(root.object);
    }
    if (root.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const variable = this.variableOf(root);
    if (variable === null || variable.defs.length === 0 || this.bindings.has(variable)) {
      return false;
    }
    return !variable.defs.every((def) => {
      if (def.type === 'ImportBinding') {
        return true;
      }
      if (def.type !== 'Variable' || def.node.init === null) {
        return false;
      }
      const init = unwrap(def.node.init);
      return (
        init.type === AST_NODE_TYPES.CallExpression &&
        init.callee.type === AST_NODE_TYPES.Identifier &&
        init.callee.name === 'require' &&
        def.node.id.type === AST_NODE_TYPES.Identifier
      );
    });
  }

  /**
   * True when `callee` names a function that decodes what it is given: a
   * global decoder (`decodeURIComponent`, `decodeURI`, `unescape`, `atob`,
   * also as a member of the global object), or a decoding export of a module
   * in `DECODERS`, reached by its import, a `require`, a member of the module
   * or a `const` bound to one of those.
   */
  decodes(callee: TSESTree.Node, depth = 0): boolean {
    const inner = unwrap(callee);
    if (inner.type === AST_NODE_TYPES.Identifier) {
      if (GLOBAL_DECODERS.has(inner.name) && this.isGlobal(inner, inner.name, false)) {
        return true;
      }
      const binding = this.moduleOf(inner, false);
      if (binding !== null) {
        const spec = DECODERS[binding.module];
        return binding.imported === '*' || binding.imported === 'default'
          ? spec?.callable === true
          : spec?.named.has(binding.imported) === true;
      }
      const init = this.constInit(inner, false);
      return init !== null && depth < MAX_DEPTH && this.decodes(init, depth + 1);
    }
    if (inner.type === AST_NODE_TYPES.CallExpression) {
      // `require('lodash.unescape')(markup)`
      const module = this.requiredModule(inner);
      return module !== null && DECODERS[module]?.callable === true;
    }
    if (inner.type !== AST_NODE_TYPES.MemberExpression) {
      return false;
    }
    const method = propertyName(inner);
    const object = unwrap(inner.object);
    if (method === null) {
      return false;
    }
    if (GLOBAL_DECODERS.has(method) && GLOBAL_OBJECTS.some((name) => this.isGlobal(object, name, false))) {
      return true;
    }
    const binding = this.moduleOf(object, false);
    const module =
      binding !== null && (binding.imported === '*' || binding.imported === 'default') ? binding.module : this.requiredModule(object);
    return module !== null && DECODERS[module]?.named.has(method) === true;
  }

  /** The module an inline `require('name')` call loads, else null. */
  private requiredModule(node: TSESTree.Node): string | null {
    const [source] = node.type === AST_NODE_TYPES.CallExpression ? node.arguments : [];
    return node.type === AST_NODE_TYPES.CallExpression &&
      node.arguments.length === 1 &&
      source !== undefined &&
      this.isGlobal(unwrap(node.callee), 'require', false)
      ? staticString(source)
      : null;
  }

  /** True for a server render of React (`renderToString(<Page />)`), whose result is always markup. */
  rendersMarkup(call: TSESTree.CallExpression): boolean {
    return this.encoderOf(call) === REACT_RENDER;
  }

  /** The encoding a call's result has, with options that switch protection off refused. */
  encodingOf(call: TSESTree.CallExpression): Encoding | null {
    const encoder = this.encoderOf(call);
    if (encoder === null) {
      return null;
    }
    // `encode(...[x])` reads the spread elements in place.
    const laid = withArguments(call, this.sourceCode);
    if (laid.arguments.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
      return null;
    }
    const safe = encoder.options === undefined ? laid.arguments.length <= 1 : encoder.options(laid, this);
    return safe ? encoder.encoding : null;
  }

  /* ---- sanitizer options --------------------------------------------- */

  /**
   * The object literal an options argument is, inline or a `const` that is
   * not exported and only ever handed to sanitizer calls, so nothing changes it.
   */
  optionsObject(node: TSESTree.Node | undefined): TSESTree.ObjectExpression | null {
    if (node === undefined) {
      return null;
    }
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.ObjectExpression) {
      return inner;
    }
    if (inner.type !== AST_NODE_TYPES.Identifier) {
      return null;
    }
    const init = this.constInit(inner);
    const variable = this.variableOf(inner);
    if (init === null || variable === null || unwrap(init).type !== AST_NODE_TYPES.ObjectExpression) {
      return null;
    }
    const exported = isReachableElsewhere(variable);
    const onlyPassed = variable.references.every((reference) => {
      if (reference.init === true) {
        return true;
      }
      const parent = reference.identifier.parent;
      return (
        parent?.type === AST_NODE_TYPES.CallExpression &&
        parent.callee !== reference.identifier &&
        this.encoderOf(parent) !== null
      );
    });
    return !exported && onlyPassed ? (unwrap(init) as TSESTree.ObjectExpression) : null;
  }

  /** Each property of an options object, or null when one is spread or computed. */
  private optionEntries(object: TSESTree.ObjectExpression): Map<string, TSESTree.Node> | null {
    const entries = new Map<string, TSESTree.Node>();
    for (const property of object.properties) {
      if (property.type !== AST_NODE_TYPES.Property) {
        return null;
      }
      const key = propertyKey(property);
      if (key === null) {
        return null;
      }
      entries.set(key, property.value);
    }
    return entries;
  }

  private isFalse(node: TSESTree.Node): boolean {
    const inner = unwrap(node);
    return inner.type === AST_NODE_TYPES.Literal && inner.value === false;
  }

  /** The strings of an array literal of string literals, else null. */
  private stringArray(node: TSESTree.Node): string[] | null {
    const inner = unwrap(node);
    if (inner.type !== AST_NODE_TYPES.ArrayExpression) {
      return null;
    }
    const values: string[] = [];
    for (const element of inner.elements) {
      const text = element === null ? null : staticString(element);
      if (text === null) {
        return null;
      }
      values.push(text);
    }
    return values;
  }

  /** `sanitizeHtml.defaults.<field>` on the sanitize-html binding, optionally `.concat([...literals])`. */
  private isSanitizeHtmlDefault(node: TSESTree.Node, field: string, safeItem: (item: string) => boolean): boolean {
    let inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.CallExpression) {
      const callee = unwrap(inner.callee);
      if (
        callee.type !== AST_NODE_TYPES.MemberExpression ||
        propertyName(callee) !== 'concat' ||
        !inner.arguments.every((arg) => this.stringArray(arg)?.every(safeItem) === true)
      ) {
        return false;
      }
      inner = unwrap(callee.object);
    }
    if (inner.type !== AST_NODE_TYPES.MemberExpression || propertyName(inner) !== field) {
      return false;
    }
    const defaults = unwrap(inner.object);
    return (
      defaults.type === AST_NODE_TYPES.MemberExpression &&
      propertyName(defaults) === 'defaults' &&
      this.moduleOf(defaults.object)?.module === 'sanitize-html'
    );
  }

  private safeAttributeName(name: string): boolean {
    const lower = name.toLowerCase();
    const star = lower.indexOf('*');
    if (star !== -1) {
      // A sanitize-html glob (`data-*`) matches any name with its literal start:
      // `o*` matches `onerror`, `s*` matches `srcdoc`.
      const prefix = lower.slice(0, star);
      return !(prefix.startsWith('on') || 'on'.startsWith(prefix) || 'srcdoc'.startsWith(prefix));
    }
    return !lower.startsWith('on') && lower !== 'srcdoc';
  }

  /** An attribute map (`{ a: ['href'], '*': ['class'] }`) that allows no event handler or `srcdoc`. */
  private safeAttributeMap(node: TSESTree.Node, tagSafe: (tag: string) => boolean): boolean {
    const object = unwrap(node);
    if (object.type !== AST_NODE_TYPES.ObjectExpression) {
      return false;
    }
    const entries = this.optionEntries(object);
    if (entries === null) {
      return false;
    }
    for (const [tag, value] of entries) {
      if (!tagSafe(tag) && tag !== '*') {
        return false;
      }
      const names = this.stringArray(value);
      if (names === null || !names.every((name) => this.safeAttributeName(name))) {
        return false;
      }
    }
    return true;
  }

  heOptionsSafe(call: TSESTree.CallExpression): boolean {
    if (call.arguments.length <= 1) {
      return true;
    }
    const object = this.optionsObject(call.arguments[1]);
    const entries = object === null ? null : this.optionEntries(object);
    const unsafeSymbols = entries?.get('allowUnsafeSymbols');
    return entries !== null && entries !== undefined && (unsafeSymbols === undefined || this.isFalse(unsafeSymbols));
  }

  serializeOptionsSafe(call: TSESTree.CallExpression): boolean {
    const options = call.arguments[1];
    if (options === undefined) {
      return true;
    }
    const inner = unwrap(options);
    if (inner.type === AST_NODE_TYPES.Literal && typeof inner.value === 'number') {
      return true;
    }
    const object = this.optionsObject(options);
    const entries = object === null ? null : this.optionEntries(object);
    const unsafe = entries?.get('unsafe');
    return entries !== null && entries !== undefined && (unsafe === undefined || this.isFalse(unsafe));
  }

  sanitizeHtmlOptionsSafe(call: TSESTree.CallExpression): boolean {
    if (call.arguments.length <= 1) {
      return true;
    }
    const object = this.optionsObject(call.arguments[1]);
    const entries = object === null ? null : this.optionEntries(object);
    if (entries === null || call.arguments.length > 2) {
      return false;
    }
    const tagSafe = (tag: string): boolean => !DANGEROUS_TAGS.has(tag.toLowerCase());
    const schemeSafe = (scheme: string): boolean => !DANGEROUS_SCHEMES.has(scheme.toLowerCase());
    for (const [key, value] of entries) {
      switch (key) {
        case 'allowedTags':
          if (!(this.stringArray(value)?.every(tagSafe) ?? this.isSanitizeHtmlDefault(value, key, tagSafe))) {
            return false;
          }
          break;
        case 'allowedAttributes':
          if (
            !this.safeAttributeMap(value, tagSafe) &&
            !this.isSanitizeHtmlDefault(value, key, (name) => this.safeAttributeName(name))
          ) {
            return false;
          }
          break;
        case 'allowVulnerableTags':
          if (!this.isFalse(value)) {
            return false;
          }
          break;
        case 'allowedSchemes':
        case 'allowedSchemesAppliedToAttributes':
          if (!(this.stringArray(value)?.every(schemeSafe) ?? this.isSanitizeHtmlDefault(value, key, schemeSafe))) {
            return false;
          }
          break;
        case 'allowedSchemesByTag': {
          const byTag = unwrap(value);
          const tags = byTag.type === AST_NODE_TYPES.ObjectExpression ? this.optionEntries(byTag) : null;
          if (tags === null) {
            return false;
          }
          for (const [tag, schemes] of tags) {
            // `data:` is media on an image, a document on an iframe or object.
            const tagSchemeSafe = (scheme: string): boolean =>
              schemeSafe(scheme) && (scheme.toLowerCase() !== 'data' || DATA_URI_MEDIA_TAGS.has(tag.toLowerCase()));
            if (this.stringArray(schemes)?.every(tagSchemeSafe) !== true) {
              return false;
            }
          }
          break;
        }
        // These rewrite tags or text after the filter runs, or decide it.
        case 'transformTags':
        case 'textFilter':
        case 'allowedScriptHostnames':
        case 'allowedScriptDomains':
          return false;
        default:
          break;
      }
    }
    // A `data:` scheme for every tag reaches an allowed iframe's `src`.
    const schemes = entries.get('allowedSchemes');
    const allowsData =
      schemes !== undefined && this.stringArray(schemes)?.some((scheme) => scheme.toLowerCase() === 'data') !== false;
    const tags = entries.get('allowedTags');
    const frames = tags === undefined ? false : this.stringArray(tags)?.some((tag) => FRAME_TAGS.has(tag.toLowerCase())) ?? true;
    return !(allowsData && frames);
  }

  xssOptionsSafe(call: TSESTree.CallExpression): boolean {
    if (call.arguments.length <= 1) {
      return true;
    }
    const object = this.optionsObject(call.arguments[1]);
    const entries = object === null ? null : this.optionEntries(object);
    if (entries === null || call.arguments.length > 2) {
      return false;
    }
    const tagSafe = (tag: string): boolean => !DANGEROUS_TAGS.has(tag.toLowerCase()) && tag.toLowerCase() !== 'iframe';
    for (const [key, value] of entries) {
      switch (key) {
        case 'whiteList':
        case 'allowList':
          if (!this.safeAttributeMap(value, tagSafe)) {
            return false;
          }
          break;
        // Callbacks that can write raw HTML or attribute values, and a custom escaper.
        case 'onTag':
        case 'onTagAttr':
        case 'onIgnoreTag':
        case 'onIgnoreTagAttr':
        case 'safeAttrValue':
        case 'escapeHtml':
          return false;
        case 'allowCommentTag':
          if (!this.isFalse(value)) {
            return false;
          }
          break;
        default:
          break;
      }
    }
    return true;
  }

  domPurifyOptionsSafe(call: TSESTree.CallExpression): boolean {
    if (call.arguments.length <= 1) {
      return true;
    }
    return call.arguments.length === 2 && this.domPurifyConfigSafe(call.arguments[1]);
  }

  /** A DOMPurify config that keeps a string result and admits no script. */
  domPurifyConfigSafe(node: TSESTree.Node | undefined): boolean {
    const object = this.optionsObject(node);
    const entries = object === null ? null : this.optionEntries(object);
    if (entries === null) {
      return false;
    }
    const tagSafe = (tag: string): boolean => !DOMPURIFY_DANGEROUS_TAGS.has(tag.toLowerCase());
    for (const [key, value] of entries) {
      switch (key) {
        // A DOM node is not a sanitized string: serializing it again is how mutation XSS gets back in.
        case 'RETURN_DOM':
        case 'RETURN_DOM_FRAGMENT':
        case 'RETURN_DOM_IMPORT':
        case 'IN_PLACE':
        case 'ALLOW_UNKNOWN_PROTOCOLS':
          if (!this.isFalse(value)) {
            return false;
          }
          break;
        case 'SAFE_FOR_XML': {
          const inner = unwrap(value);
          if (!(inner.type === AST_NODE_TYPES.Literal && inner.value === true)) {
            return false;
          }
          break;
        }
        case 'ADD_TAGS':
        case 'ALLOWED_TAGS':
          if (this.stringArray(value)?.every(tagSafe) !== true) {
            return false;
          }
          break;
        case 'ADD_ATTR':
        case 'ALLOWED_ATTR':
          if (this.stringArray(value)?.every((name) => this.safeAttributeName(name)) !== true) {
            return false;
          }
          break;
        // A URI-safe attribute skips the scheme check, so `href` would keep `javascript:`.
        case 'ADD_URI_SAFE_ATTR':
          if (this.stringArray(value)?.every((name) => this.safeAttributeName(name) && !isUrlAttribute(name)) !== true) {
            return false;
          }
          break;
        case 'ADD_DATA_URI_TAGS':
          if (this.stringArray(value)?.every((tag) => DATA_URI_MEDIA_TAGS.has(tag.toLowerCase())) !== true) {
            return false;
          }
          break;
        // Another namespace or the XHTML parser read the markup differently from the page.
        case 'NAMESPACE':
          if (staticString(value) !== 'http://www.w3.org/1999/xhtml') {
            return false;
          }
          break;
        case 'PARSER_MEDIA_TYPE':
          if (staticString(value)?.toLowerCase() !== 'text/html') {
            return false;
          }
          break;
        case 'ALLOWED_URI_REGEXP':
        case 'CUSTOM_ELEMENT_HANDLING':
          return false;
        default:
          break;
      }
    }
    return true;
  }

  /* ---- shared module state ------------------------------------------ */

  /** Adds to {@link weakenedModules} each module whose shared defaults this file may change. */
  findChangedDefaults(): void {
    for (const [variable, binding] of this.bindings) {
      const shared = SHARED_DEFAULTS[binding.module];
      const whole = binding.imported === '*' || binding.imported === 'default';
      if (shared === undefined || (!whole && !shared.fields.has(binding.imported))) {
        continue;
      }
      if (this.moduleDefaultsChanged(variable, whole ? shared.fields : null, shared.encoder)) {
        this.weakenedModules.add(binding.module);
      }
    }
  }

  /**
   * True when a module's shared defaults (`sanitizeHtml.defaults`,
   * `xss.whiteList`) may be changed through `variable`: a binding of the
   * module, whose `fields` hold the defaults, or of the defaults object
   * itself (`fields` null). A call of the module, a method call on it and a
   * `const` alias are followed. A read of the defaults leaves them unchanged
   * only when it is copied (`.concat()`, `.slice()`, `.length`) or handed
   * straight to a call of `encoder`; a write, any other use, or the binding
   * handed on may change them.
   */
  private moduleDefaultsChanged(
    variable: Variable,
    fields: ReadonlySet<string> | null,
    encoder: Encoder,
    seen: Set<Variable> = new Set(),
  ): boolean {
    if (seen.has(variable)) {
      return false;
    }
    seen.add(variable);
    for (const reference of variable.references) {
      if (reference.init === true) {
        continue;
      }
      const id = reference.identifier;
      const parent = id.parent;
      if (fields === null) {
        if (!this.defaultsReadOnly(id, encoder)) {
          return true;
        }
      } else if (parent?.type === AST_NODE_TYPES.CallExpression && parent.callee === id) {
        continue;
      } else if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === id) {
        const name = propertyName(parent);
        if (name === null || (fields.has(name) && !this.defaultsReadOnly(parent, encoder))) {
          return true;
        }
      } else if (
        parent?.type === AST_NODE_TYPES.VariableDeclarator &&
        parent.init === id &&
        parent.id.type === AST_NODE_TYPES.Identifier &&
        parent.parent.kind === 'const'
      ) {
        const alias = this.variableOf(parent.id);
        if (alias === null || this.moduleDefaultsChanged(alias, fields, encoder, seen)) {
          return true;
        }
      } else {
        return true;
      }
    }
    return false;
  }

  /** True when a read of shared defaults at `node` neither writes them nor lets them escape. */
  private defaultsReadOnly(node: TSESTree.Node, encoder: Encoder): boolean {
    let top: TSESTree.Node = node;
    while (top.parent?.type === AST_NODE_TYPES.MemberExpression && top.parent.object === top) {
      top = top.parent;
    }
    const parent = top.parent;
    if (parent === undefined || isWriteTarget(top)) {
      return false;
    }
    if (top !== node && top.type === AST_NODE_TYPES.MemberExpression) {
      const name = propertyName(top) ?? '';
      if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee === top) {
        return COPYING_METHODS.has(name);
      }
      if (name === 'length') {
        return true;
      }
    }
    // Handed to the sanitizer inline, or in a `const` only ever handed to it.
    let current: TSESTree.Node = top;
    for (;;) {
      const holder: TSESTree.Node | undefined = current.parent;
      if (holder === undefined) {
        return false;
      }
      if (
        holder.type === AST_NODE_TYPES.SpreadElement ||
        holder.type === AST_NODE_TYPES.ObjectExpression ||
        holder.type === AST_NODE_TYPES.ArrayExpression ||
        (holder.type === AST_NODE_TYPES.Property && holder.value === current)
      ) {
        current = holder;
        continue;
      }
      if (holder.type === AST_NODE_TYPES.CallExpression && holder.callee !== current) {
        return this.encoderOf(holder) === encoder;
      }
      if (
        holder.type === AST_NODE_TYPES.VariableDeclarator &&
        holder.init === current &&
        current.type === AST_NODE_TYPES.ObjectExpression &&
        holder.id.type === AST_NODE_TYPES.Identifier
      ) {
        return this.optionsObject(holder.id) !== null;
      }
      return false;
    }
  }

  /* ---- React rendering ----------------------------------------------- */

  /**
   * True when a React render call writes no `dangerouslySetInnerHTML` that is
   * not safe as element text. The element is read with every component,
   * element and object it names in this file; what is imported or received
   * as a parameter cannot be read.
   */
  reactRenderSafe(call: TSESTree.CallExpression): boolean {
    const cached = this.reactCache.get(call);
    if (cached !== undefined) {
      return cached;
    }
    const [element] = call.arguments;
    if (element === undefined) {
      return true;
    }
    if (element.type === AST_NODE_TYPES.SpreadElement || this.reactActive.has(call)) {
      return false;
    }
    this.reactActive.add(call);
    const safe = this.markupTreeSafe(element, call);
    this.reactActive.delete(call);
    this.reactCache.set(call, safe);
    return safe;
  }

  private markupTreeSafe(root: TSESTree.Node, sink: TSESTree.Node): boolean {
    const seen = new Set<TSESTree.Node>();
    const stack: TSESTree.Node[] = [root];
    const follow = (variable: Variable | null): void => {
      for (const def of variable?.defs ?? []) {
        if (def.type === 'Variable' && def.node.init !== null) {
          stack.push(def.node.init);
        } else if (def.type === 'FunctionName' || def.type === 'ClassName') {
          stack.push(def.node);
        }
      }
    };
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (seen.has(node)) {
        continue;
      }
      seen.add(node);
      if (seen.size > MAX_SCAN) {
        return false;
      }
      if (
        node.type === AST_NODE_TYPES.JSXAttribute &&
        node.name.type === AST_NODE_TYPES.JSXIdentifier &&
        node.name.name === 'dangerouslySetInnerHTML'
      ) {
        const value = node.value?.type === AST_NODE_TYPES.JSXExpressionContainer ? node.value.expression : null;
        if (value === null || value.type === AST_NODE_TYPES.JSXEmptyExpression || !this.innerHtmlSafe(value, sink)) {
          return false;
        }
        continue;
      }
      if (node.type === AST_NODE_TYPES.Property && propertyKey(node) === 'dangerouslySetInnerHTML') {
        if (!this.innerHtmlSafe(node.value, sink)) {
          return false;
        }
        continue;
      }
      if (node.type === AST_NODE_TYPES.JSXOpeningElement) {
        let name: TSESTree.JSXTagNameExpression = node.name;
        while (name.type === AST_NODE_TYPES.JSXMemberExpression) {
          name = name.object;
        }
        if (name.type === AST_NODE_TYPES.JSXIdentifier) {
          follow(findVariable(this.sourceCode.getScope(node), name.name));
        }
      } else if (node.type === AST_NODE_TYPES.Identifier) {
        follow(this.variableOf(node));
      }
      for (const key of this.sourceCode.visitorKeys[node.type] ?? []) {
        const child = (node as unknown as Record<string, unknown>)[key];
        for (const item of Array.isArray(child) ? child : [child]) {
          if (item !== null && typeof item === 'object' && 'type' in item) {
            stack.push(item as TSESTree.Node);
          }
        }
      }
    }
    return true;
  }

  /**
   * `{ __html: value }` whose value is safe as element text: the literal
   * itself, or one reached through exact moves (`./value-flow`), so a `const`
   * holding it counts only while nothing can change it.
   */
  private innerHtmlSafe(node: TSESTree.Node, sink: TSESTree.Node): boolean {
    const object = markupObjectAt(node, this.sourceCode);
    if (object === null) {
      return false;
    }
    return object.properties.every((property) => {
      if (property.type !== AST_NODE_TYPES.Property) {
        return false;
      }
      const key = propertyKey(property);
      return key !== null && (key !== '__html' || this.safeIn(property.value, 'text', sink));
    });
  }

  /* ---- `.replace` chains --------------------------------------------- */

  private patternOf(node: TSESTree.Node | undefined, method: string): { info: PatternInfo | null; global: boolean } {
    if (node === undefined || node.type === AST_NODE_TYPES.SpreadElement) {
      return { info: null, global: false };
    }
    let inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.Identifier) {
      // A `const` regex: `replace` with a global regex starts from index 0 whatever `lastIndex` holds.
      const init = this.constInit(inner);
      const regex = init === null ? null : unwrap(init);
      if (regex?.type === AST_NODE_TYPES.Literal && 'regex' in regex && regex.regex !== undefined) {
        inner = regex;
      }
    }
    if (inner.type === AST_NODE_TYPES.Literal && 'regex' in inner && inner.regex !== undefined) {
      const { pattern, flags } = inner.regex;
      return { info: parseRegexPattern(pattern, flags), global: flags.includes('g') && !flags.includes('y') };
    }
    const text = staticString(inner) ?? (inner.type === AST_NODE_TYPES.Identifier ? this.constString(inner) : null);
    if (text === null || text === '') {
      return { info: null, global: false };
    }
    const chars = new Set(text);
    return {
      info: { matchable: chars, covers: text.length === 1 ? chars : new Set() },
      global: method === 'replaceAll',
    };
  }

  private constString(node: TSESTree.Identifier): string | null {
    const init = this.constInit(node);
    return init === null ? null : staticString(init);
  }

  /** True when every use of a `const` object is a computed read (`MAP[c]`), so nothing changes it. */
  private isFrozenTable(node: TSESTree.Identifier): boolean {
    const variable = this.variableOf(node);
    if (variable === null || isReachableElsewhere(variable)) {
      return false;
    }
    return variable.references.every((reference) => {
      if (reference.init === true) {
        return true;
      }
      const parent = reference.identifier.parent;
      if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== reference.identifier) {
        return false;
      }
      const user = parent.parent;
      return !(
        (user?.type === AST_NODE_TYPES.AssignmentExpression && user.left === parent) ||
        user?.type === AST_NODE_TYPES.UpdateExpression ||
        (user?.type === AST_NODE_TYPES.UnaryExpression && user.operator === 'delete')
      );
    });
  }

  private replacementOf(node: TSESTree.Node | undefined): Replacement {
    if (node === undefined || node.type === AST_NODE_TYPES.SpreadElement) {
      return { kind: 'unknown' };
    }
    const inner = unwrap(node);
    const text = staticString(inner) ?? (inner.type === AST_NODE_TYPES.Identifier ? this.constString(inner) : null);
    if (text !== null) {
      return { kind: 'text', text };
    }
    const fn = this.functionOf(inner);
    const param = fn?.params[0];
    const body = fn === null ? null : returnedExpression(fn);
    if (fn === null || param?.type !== AST_NODE_TYPES.Identifier || body === null) {
      return { kind: 'unknown' };
    }
    const isParam = (candidate: TSESTree.Node): boolean => {
      const id = unwrap(candidate);
      return id.type === AST_NODE_TYPES.Identifier && id.name === param.name && this.variableOf(id)?.defs[0]?.name === param;
    };
    const expression = unwrap(body);
    // `c => MAP[c]` over a literal table of plain strings.
    if (expression.type === AST_NODE_TYPES.MemberExpression && expression.computed && isParam(expression.property)) {
      const table = unwrap(expression.object);
      let object: TSESTree.Node | null = null;
      if (table.type === AST_NODE_TYPES.ObjectExpression) {
        object = table;
      } else if (table.type === AST_NODE_TYPES.Identifier && this.isFrozenTable(table)) {
        object = this.constInit(table);
      }
      const entries = object !== null && unwrap(object).type === AST_NODE_TYPES.ObjectExpression
        ? this.optionEntries(unwrap(object) as TSESTree.ObjectExpression)
        : null;
      if (entries === null) {
        return { kind: 'unknown' };
      }
      const keys = new Set<string>();
      for (const [key, value] of entries) {
        const replacement = staticString(value);
        if (replacement === null || MARKUP.test(replacement)) {
          return { kind: 'unknown' };
        }
        keys.add(key);
      }
      return { kind: 'map', keys };
    }
    // `c => '&#' + c.charCodeAt(0) + ';'` and its template form.
    const texts: string[] = [];
    const parts: TSESTree.Node[] = [];
    const collect = (part: TSESTree.Node): void => {
      const piece = unwrap(part);
      if (piece.type === AST_NODE_TYPES.BinaryExpression && piece.operator === '+') {
        collect(piece.left);
        collect(piece.right);
      } else if (piece.type === AST_NODE_TYPES.TemplateLiteral) {
        piece.quasis.forEach((quasi, index) => {
          texts.push(quasi.value.cooked ?? '<');
          const next = piece.expressions[index];
          if (next !== undefined) {
            collect(next);
          }
        });
      } else if (piece.type === AST_NODE_TYPES.Literal) {
        texts.push(typeof piece.value === 'string' ? piece.value : '<');
      } else {
        parts.push(piece);
      }
    };
    collect(expression);
    const charCodes = parts.every((piece) => {
      if (piece.type !== AST_NODE_TYPES.CallExpression) {
        return false;
      }
      const callee = unwrap(piece.callee);
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        isParam(callee.object) &&
        (propertyName(callee) === 'charCodeAt' || propertyName(callee) === 'codePointAt')
      );
    });
    return parts.length > 0 && charCodes && texts.every((text) => !MARKUP.test(text))
      ? { kind: 'charcode' }
      : { kind: 'unknown' };
  }

  /**
   * True when a `.replace` / `.replaceAll` chain is safe in `context`. Steps
   * run innermost first. A step counts as encoding a character only when it
   * is global (`replaceAll`, or a regex with `g` and no `y`), consumes every
   * occurrence of the character, and writes text with no markup character
   * (an entity, nothing, or a lookup table or char code function that does).
   * A later step that writes a markup character or puts the match back undoes
   * the chain.
   */
  private chainSafeIn(call: TSESTree.CallExpression, context: HtmlContext, sink: TSESTree.Node, depth: number): boolean {
    const steps: TSESTree.CallExpression[] = [];
    let current: TSESTree.Node = call;
    for (let i = 0; i < 16; i += 1) {
      const inner = unwrap(current);
      if (inner.type !== AST_NODE_TYPES.CallExpression) {
        break;
      }
      const callee = unwrap(inner.callee);
      const method = callee.type === AST_NODE_TYPES.MemberExpression ? propertyName(callee) : null;
      if (callee.type !== AST_NODE_TYPES.MemberExpression || (method !== 'replace' && method !== 'replaceAll')) {
        break;
      }
      steps.unshift(inner);
      current = callee.object;
    }
    const base = current;
    const covered = new Set<string>();
    let baseValid = true;
    let restricted = false;
    for (const step of steps) {
      const callee = unwrap(step.callee) as TSESTree.MemberExpression;
      const { info, global } = this.patternOf(step.arguments[0], propertyName(callee) ?? '');
      const replacement = this.replacementOf(step.arguments[1]);
      const reset = (): void => {
        covered.clear();
        baseValid = false;
      };
      if (replacement.kind === 'text' && !substitutes(replacement.text)) {
        if (!MARKUP.test(replacement.text)) {
          if (global && info !== null) {
            for (const char of info.covers) {
              covered.add(char);
            }
          }
          // A reference written or reshaped here may decode to `:` in a URL.
          restricted ||= replacement.text.includes('&') || touchesReferences(info?.matchable ?? null);
        } else if (info !== null && !touchesReferences(info.matchable) && SAFE_MARKUP.test(replacement.text)) {
          // `<br>` for a newline: author markup between escaped text.
          restricted = true;
        } else {
          reset();
        }
      } else if (replacement.kind === 'map' || replacement.kind === 'charcode') {
        if (global && info !== null) {
          for (const char of info.covers) {
            if (replacement.kind === 'charcode' || replacement.keys.has(char)) {
              covered.add(char);
            }
          }
        }
        restricted = true;
      } else {
        reset();
      }
    }
    const chain: Encoding | null = ESCAPE_ALL_CHARS.every((char) => covered.has(char))
      ? 'escape-all'
      : ESCAPE_QUOT_CHARS.every((char) => covered.has(char))
        ? 'escape-quot'
        : null;
    if (restricted && !MARKUP_SAFE.has(context)) {
      return false;
    }
    return (
      (chain !== null && SAFE_IN[chain].has(context)) || (baseValid && this.safeIn(base, context, sink, depth + 1))
    );
  }

  /* ---- constants and guards ------------------------------------------ */

  /** True when the value is a member of request input, directly or through `const` bindings. */
  isRequestInput(node: TSESTree.Node, depth = 0): boolean {
    if (depth > MAX_DEPTH) {
      return true;
    }
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.MemberExpression) {
      let root: TSESTree.Node = inner;
      let field: string | null = null;
      while (root.type === AST_NODE_TYPES.MemberExpression) {
        field = propertyName(root);
        root = unwrap(root.object);
      }
      if (root.type === AST_NODE_TYPES.Identifier && REQUEST_OBJECTS.has(root.name)) {
        return field !== null && REQUEST_FIELDS.has(field);
      }
      return this.isRequestInput(root, depth + 1);
    }
    if (inner.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const variable = this.variableOf(inner);
    const def = variable?.defs[0];
    if (def?.type === 'Parameter') {
      // A Nest handler parameter bound with `@Body()`, `@Query()` and the like.
      return decoratorsOf(def.name).some(({ name }) => REQUEST_DECORATORS.has(name));
    }
    if (def?.type === 'Variable' && def.node.init !== null) {
      return this.isRequestInput(def.node.init, depth + 1);
    }
    return false;
  }

  /**
   * True when a `.length` or `.size` read off `node` may be text of the requester: request input, a name a `const` takes
   * straight from it, `||` / `??` / `&&` / `?:` with such a side, `JSON.parse` of one of these, or the body of a Koa request.
   */
  private isRequestCount(node: TSESTree.Node, depth = 0): boolean {
    const inner = unwrap(node);
    const next = (child: TSESTree.Node): boolean => depth < MAX_DEPTH && this.isRequestCount(child, depth + 1);
    if (this.isRequestInput(inner)) {
      return true;
    }
    switch (inner.type) {
      case AST_NODE_TYPES.LogicalExpression:
        // `a && b` is `a` only when `a` is falsy, and then its count is `0` or nothing.
        return (inner.operator !== '&&' && next(inner.left)) || next(inner.right);
      case AST_NODE_TYPES.ConditionalExpression:
        return next(inner.consequent) || next(inner.alternate);
      case AST_NODE_TYPES.CallExpression: {
        const callee = unwrap(inner.callee);
        const parses = callee.type === AST_NODE_TYPES.MemberExpression && propertyName(callee) === 'parse';
        return parses && this.isGlobal(unwrap(callee.object), 'JSON', false) && inner.arguments[0] !== undefined && next(inner.arguments[0]);
      }
      default: {
        const [field, below] = this.requestKeys(inner) ?? [];
        return field != null && (REQUEST_FIELDS.has(field) || (field === 'request' && below === 'body'));
      }
    }
  }

  /** The first two keys `node` reads below a request object, through members and `const` bindings, else null. */
  private requestKeys(node: TSESTree.Node, depth = 0): readonly (string | null)[] | null {
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.MemberExpression) {
      const above = this.requestKeys(inner.object, depth);
      return above === null || above.length > 1 ? above : [...above, propertyName(inner)];
    }
    if (inner.type !== AST_NODE_TYPES.Identifier || depth > MAX_DEPTH) {
      return null;
    }
    if (REQUEST_OBJECTS.has(inner.name)) {
      return [];
    }
    const variable = this.variableOf(inner);
    const def = variable?.defs[0];
    if (variable?.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const' || def.node.init === null) {
      return null;
    }
    const keys = patternKeys(def.name, def.node.id);
    const above = keys === null ? null : this.requestKeys(def.node.init, depth + 1);
    return above === null || keys === null ? null : [...above, ...keys].slice(0, 2);
  }

  /** True when the identifier is bound by `for (const x of LIST)` over a literal array nothing changes. */
  private isLiteralLoopBinding(node: TSESTree.Identifier): boolean {
    const variable = this.variableOf(node);
    const def = variable?.defs[0];
    if (variable?.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const') {
      return false;
    }
    const loop = def.parent.parent;
    if (loop?.type !== AST_NODE_TYPES.ForOfStatement || loop.left !== def.parent) {
      return false;
    }
    let list = unwrap(loop.right);
    if (list.type === AST_NODE_TYPES.Identifier) {
      const listVariable = this.variableOf(list);
      const init = this.constInit(list);
      const exported = listVariable !== null && listVariable !== undefined && isReachableElsewhere(listVariable);
      const readOnly = listVariable?.references.every((reference) => {
        const parent = reference.identifier.parent;
        if (reference.init === true || (parent?.type === AST_NODE_TYPES.ForOfStatement && parent.right === reference.identifier)) {
          return true;
        }
        return (
          parent?.type === AST_NODE_TYPES.MemberExpression &&
          parent.object === reference.identifier &&
          READ_ONLY_ARRAY_METHODS.has(propertyName(parent) ?? '') &&
          !(parent.parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.parent.left === parent)
        );
      });
      if (init === null || exported || readOnly !== true) {
        return false;
      }
      list = unwrap(init);
    }
    const literalOnly = (element: TSESTree.Node | null): boolean => {
      if (element === null) {
        return true;
      }
      const inner = unwrap(element);
      if (inner.type === AST_NODE_TYPES.ArrayExpression) {
        return inner.elements.every((child) => child?.type !== AST_NODE_TYPES.SpreadElement && literalOnly(child));
      }
      return inner.type === AST_NODE_TYPES.Literal && !('regex' in inner && inner.regex !== undefined);
    };
    return list.type === AST_NODE_TYPES.ArrayExpression && literalOnly(list);
  }

  /**
   * True when the identifier is bound by `const { length } = list` (or
   * `size`, also renamed: `{ length: n }`) at the top of the pattern, with no
   * default value, and `list` is shown by this file to be an array, a string,
   * a `Map` or a `Set` (`isCollection`), whose `length` or `size` is a number.
   * A lone `length` may also come from outside the file (`isOutsideResult`).
   * Any other source may be an object that holds a string under that name.
   */
  private isCountBinding(node: TSESTree.Identifier): boolean {
    const variable = this.variableOf(node);
    const def = variable?.defs[0];
    if (
      variable?.defs.length !== 1 ||
      def?.type !== 'Variable' ||
      def.parent.kind !== 'const' ||
      def.node.init === null ||
      def.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
      variable.references.some((reference) => reference.isWrite() && !reference.init)
    ) {
      return false;
    }
    const property = def.name.parent;
    if (property.type !== AST_NODE_TYPES.Property || property.parent !== def.node.id || property.value !== def.name) {
      return false;
    }
    const key = propertyKey(property);
    const outside = key === 'length' && isLoneLength(def.node.id) && this.isOutsideResult(def.node.init);
    return outside || ((key === 'length' || key === 'size') && this.isCollection(def.node.init, key));
  }

  /**
   * True when `node` is what a function outside this file returned: a call, awaited or not, or a `const` bound to one that is
   * only read. A file that runs code from text or loads a module unseen proves none of this.
   */
  private isOutsideResult(node: TSESTree.Node): boolean {
    const inner = peelTypes(node);
    const variable = inner.type === AST_NODE_TYPES.Identifier ? this.variableOf(inner) : null;
    const compute = (): boolean => {
      const { dynamicCode, dynamicImport, moduleRegistry, selfLoad, words } = this.fileFacts();
      const hidden = dynamicCode || dynamicImport || moduleRegistry || selfLoad || words.has('createRequire') || words.has("'createRequire");
      const init = inner.type === AST_NODE_TYPES.Identifier ? this.constInit(inner) : inner;
      const read = variable?.references.every((reference) => reference.init === true || onlyReadsList(reference.identifier)) !== false;
      return !hidden && init !== null && read && (variable === null || !isReachableElsewhere(variable)) && this.isOutsideCall(init);
    };
    const outside = this.outsideResults.get(variable ?? inner) ?? compute();
    this.outsideResults.set(variable ?? inner, outside);
    return outside;
  }

  /** True for a call, or its awaited result, of a function outside this file that is given nothing it could hand back as an object. */
  private isOutsideCall(node: TSESTree.Node): boolean {
    const settled = peelTypes(node);
    const call = settled.type === AST_NODE_TYPES.AwaitExpression ? peelTypes(settled.argument) : settled;
    if (call.type !== AST_NODE_TYPES.CallExpression || call.optional) {
      return false;
    }
    const { words, texts } = this.fileFacts();
    const keys: string[] = [];
    let root: TSESTree.Node = call.callee;
    for (; root.type === AST_NODE_TYPES.MemberExpression; root = root.object) {
      const name = root.property.type === AST_NODE_TYPES.Identifier ? root.property.name : 'get';
      // A second writing may replace the function through another reference (`other.db.all = f`).
      const again = root.object.type !== AST_NODE_TYPES.ThisExpression && (words.get(name) !== 1 || texts.has(name));
      if (root.computed || root.optional || again || namesReader(name)) {
        return false;
      }
      keys.unshift(name);
    }
    const injected = root.type === AST_NODE_TYPES.ThisExpression;
    const outside = injected ? this.isInjected(root, keys) : root.type === AST_NODE_TYPES.Identifier && this.isOutsideRoot(root);
    const called = keys.at(-1) ?? (root.type === AST_NODE_TYPES.Identifier ? importedBinding(root, this.sourceCode)?.imported : null) ?? '';
    // A function that looks records up by a text may be given text from the request.
    const lookup = /^(?:search|find)(?![a-z])/u.test(called);
    const field = lookup && injected && call.arguments.length === 1;
    return outside && call.arguments.every((arg) => this.isPlainArgument(arg) || (lookup && this.isText(arg)) || (field && this.isFieldParameter(arg)));
  }

  /**
   * True when the name is an import, a `require` or a global this file does not set, and the file uses it once: a second use may
   * put request data into the object or replace its function.
   */
  private isOutsideRoot(root: TSESTree.Identifier): boolean {
    const { words, texts } = this.fileFacts();
    const unset = words.get(root.name) === 1 && !texts.has(root.name) && !words.has('[]') && this.globalObjectUses().read;
    return !NOT_OUTSIDE.has(root.name) && !namesReader(root.name) && (this.variableOf(root)?.defs.length ? this.isSoleImport(root) : unset);
  }

  /** True for the one use of a name that is all the file takes from a module, whose path is written once, with no reader word in either. */
  private isSoleImport(name: TSESTree.Node): boolean {
    const variable = name.type === AST_NODE_TYPES.Identifier ? this.variableOf(name) : null;
    const binding = name.type === AST_NODE_TYPES.Identifier ? importedBinding(name, this.sourceCode) : null;
    const def = variable?.defs[0];
    if (binding === null || variable === null || def === undefined) {
      return false;
    }
    const taken = this.sourceCode.getDeclaredVariables(def.type === 'ImportBinding' ? def.parent : def.node);
    const uses = variable.references.length - (variable.references[0]?.init === true ? 1 : 0);
    const once = taken.length === 1 && uses === 1 && this.fileFacts().words.get(moduleWord(binding.module)) === 1;
    return once && !namesReader(binding.module) && !namesReader(binding.imported);
  }

  /**
   * True for `this.search.find` in a method of a class that holds `search` as a `readonly` constructor property typed by an import.
   * The class has no other member, and the rest of the file is imports and text replacers, so no other code of it gets an instance.
   * The method writes `this` once and no second name or text for the property, itself or the class, computes no key and does not
   * use `Object` or `Reflect`.
   */
  private isInjected(root: TSESTree.Node, [service = '', ...methods]: readonly string[]): boolean {
    const { words, texts } = this.fileFacts();
    const owner = this.sourceCode.getAncestors(root).filter(({ type }) => /^(?:Function|ClassBody)/u.test(type)).at(-1)?.parent;
    if (words.get('this') !== 1 || owner?.type !== AST_NODE_TYPES.MethodDefinition || owner.kind !== 'method' || owner.static) {
      return false;
    }
    const { body, parent: holder } = owner.parent;
    const maker = body.find((member) => member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor');
    const { params, body: made } = maker?.type === AST_NODE_TYPES.MethodDefinition ? maker.value : owner.value;
    // A default value of a parameter could reach the others through `arguments`.
    const held = params.map((param) =>
      param.type === AST_NODE_TYPES.TSParameterProperty && param.readonly && param.parameter.type === AST_NODE_TYPES.Identifier ? param.parameter : null,
    );
    const type = held.find((param) => param?.name === service)?.typeAnnotation?.typeAnnotation;
    const written = (name: string): number => (texts.has(name) ? 0 : (words.get(name) ?? 0));
    const names = ['constructor', holder.id?.name ?? '', owner.key.type === AST_NODE_TYPES.Identifier ? owner.key.name : ''];
    return (
      this.sourceCode.ast.body.every((statement) => this.isBystander('declaration' in statement ? statement.declaration : statement, holder)) &&
      body.every((member) => member === maker || member === owner) &&
      methods.length === 1 &&
      made?.body.length === 0 &&
      !held.includes(null) &&
      type?.type === AST_NODE_TYPES.TSTypeReference &&
      this.isSoleImport(type.typeName) &&
      holder.superClass === null &&
      written(service) === 2 &&
      names.every((name) => written(name) === 1) &&
      !['[]', '@()', 'Object', 'Reflect'].some((word) => words.has(word))
    );
  }

  /** True for the class itself, an import, and `function escapeHtml(s) { return String(s).replace(/&/g, '&amp;'); }`. */
  private isBystander(node: TSESTree.Node | null, holder: TSESTree.Node): boolean {
    let text = node?.type === AST_NODE_TYPES.FunctionDeclaration && node.params.length === 1 && node.body.body.length === 1 ? returnedExpression(node) : null;
    while (text?.type === AST_NODE_TYPES.CallExpression && text.callee.type === AST_NODE_TYPES.MemberExpression && text.arguments.every(isLiteral)) {
      text = /^replace(?:All)?$/u.test(propertyName(text.callee) ?? '') ? text.callee.object : null;
    }
    const source = text?.type === AST_NODE_TYPES.CallExpression && this.isGlobal(text.callee, 'String') ? text.arguments[0] : text;
    return node === holder || node?.type === AST_NODE_TYPES.ImportDeclaration || source?.type === AST_NODE_TYPES.Identifier;
  }

  /** True for an argument that holds author data and numbers only. */
  private isPlainArgument(node: TSESTree.Node | null): boolean {
    const inner = node === null ? null : peelTypes(node);
    switch (inner?.type) {
      case AST_NODE_TYPES.Literal:
      case AST_NODE_TYPES.CallExpression:
        return this.isConstant(inner);
      case AST_NODE_TYPES.TemplateLiteral:
      case AST_NODE_TYPES.ArrayExpression:
        return ('elements' in inner ? inner.elements : inner.expressions).every((part) => this.isPlainArgument(part));
      case AST_NODE_TYPES.ObjectExpression:
        return inner.properties.every((part) => part.type === AST_NODE_TYPES.Property && !part.computed && this.isPlainArgument(part.value));
      case AST_NODE_TYPES.Identifier:
        // An object or list a name holds may have been filled since.
        return peelTypes(this.constInit(inner) ?? inner).type === AST_NODE_TYPES.Literal;
      default:
        return false;
    }
  }

  /** True for `String(x)`, a template, or a `const` holding one: a text, whatever the request holds. */
  private isText(node: TSESTree.Node): boolean {
    const inner = peelTypes(node);
    const held = inner.type === AST_NODE_TYPES.Identifier ? peelTypes(this.constInit(inner) ?? inner) : inner;
    return held.type === AST_NODE_TYPES.TemplateLiteral || (held.type === AST_NODE_TYPES.CallExpression && this.isGlobal(held.callee, 'String'));
  }

  /** True for a parameter that one decorator binds to one named field (`@Query('q') q`), never written. */
  private isFieldParameter(node: TSESTree.Node): boolean {
    const variable = node.type === AST_NODE_TYPES.Identifier ? this.variableOf(node) : null;
    const name = variable?.defs[0]?.type === 'Parameter' ? variable.defs[0].name : node;
    const field = decoratorsOf(name).some(({ name: from, args }) => FIELD_DECORATORS.has(from) && args[0] !== undefined && staticString(args[0]) !== null);
    const plain = name.parent?.type !== AST_NODE_TYPES.AssignmentPattern || this.isPlainArgument(name.parent.right);
    return field && plain && variable?.references.every((reference) => !reference.isWrite() || reference.init === true) === true;
  }

  /**
   * True when the expression is, by what this file shows, a built-in
   * collection whose `key` (`length` or `size`) is a number:
   *
   *  - for `length`: an array literal, a string or template literal,
   *    `Array.from(...)` / `Array.of(...)` / `new Array(...)`, and the result
   *    of `.map(...)`, `.filter(...)` or `.split(...)`;
   *  - for `size`: `new Map(...)` / `new Set(...)`;
   *  - a `const` declared once whose initializer is one of these.
   *
   * A parameter, a member, an awaited value, `||` / `??` / `?:`, an import
   * and any other call are not shown to be one, whatever a type annotation
   * says: an annotation on request data proves nothing.
   */
  private isCollection(node: TSESTree.Node, key: 'length' | 'size', depth = 0): boolean {
    const inner = peelTypes(node);
    switch (inner.type) {
      case AST_NODE_TYPES.ArrayExpression:
      case AST_NODE_TYPES.TemplateLiteral:
        return key === 'length';
      case AST_NODE_TYPES.Literal:
        return key === 'length' && typeof inner.value === 'string';
      case AST_NODE_TYPES.NewExpression:
        return key === 'length'
          ? this.isGlobal(inner.callee, 'Array')
          : this.isGlobal(inner.callee, 'Map') || this.isGlobal(inner.callee, 'Set');
      case AST_NODE_TYPES.CallExpression: {
        const callee = inner.callee;
        const method = callee.type === AST_NODE_TYPES.MemberExpression && !callee.optional ? propertyName(callee) : null;
        if (key !== 'length' || callee.type !== AST_NODE_TYPES.MemberExpression || method === null || inner.optional) {
          return false;
        }
        return this.isGlobal(callee.object, 'Array') ? method === 'from' || method === 'of' : ARRAY_RESULTS.has(method);
      }
      case AST_NODE_TYPES.Identifier: {
        const variable = this.variableOf(inner);
        const def = variable?.defs[0];
        if (
          depth > MAX_DEPTH ||
          variable?.defs.length !== 1 ||
          def?.type !== 'Variable' ||
          def.parent.kind !== 'const' ||
          def.node.id.type !== AST_NODE_TYPES.Identifier ||
          def.node.init === null
        ) {
          return false;
        }
        return this.isCollection(def.node.init, key, depth + 1);
      }
      default:
        return false;
    }
  }

  private isDate(node: TSESTree.Node): boolean {
    const inner = unwrap(node);
    if (inner.type === AST_NODE_TYPES.NewExpression) {
      return this.isGlobal(inner.callee, 'Date');
    }
    if (inner.type === AST_NODE_TYPES.Identifier) {
      const init = this.constInit(inner);
      return init !== null && this.isDate(init);
    }
    return false;
  }

  /** A value that is a number, a boolean or author text: safe anywhere. */
  isConstant(node: TSESTree.Node, depth = 0): boolean {
    if (depth > MAX_DEPTH) {
      return false;
    }
    const inner = unwrap(node);
    switch (inner.type) {
      case AST_NODE_TYPES.Literal:
        return true;
      case AST_NODE_TYPES.Identifier:
        return (
          ['undefined', 'NaN', 'Infinity'].some((name) => this.isGlobal(inner, name)) ||
          this.isLiteralLoopBinding(inner) ||
          this.isCountBinding(inner)
        );
      case AST_NODE_TYPES.UnaryExpression:
        return ['-', '+', '!', '~', 'typeof', 'void'].includes(inner.operator);
      case AST_NODE_TYPES.BinaryExpression:
        return inner.operator !== '+' || (this.isConstant(inner.left, depth + 1) && this.isConstant(inner.right, depth + 1));
      case AST_NODE_TYPES.UpdateExpression:
        return true;
      case AST_NODE_TYPES.MemberExpression: {
        const name = propertyName(inner);
        return (name === 'length' || name === 'size') && !this.isRequestCount(inner.object);
      }
      case AST_NODE_TYPES.CallExpression: {
        const callee = unwrap(inner.callee);
        if (callee.type === AST_NODE_TYPES.Identifier) {
          return NUMERIC_GLOBALS.has(callee.name) && this.isGlobal(callee, callee.name);
        }
        if (callee.type !== AST_NODE_TYPES.MemberExpression) {
          return false;
        }
        const method = propertyName(callee) ?? '';
        const object = unwrap(callee.object);
        if (this.isGlobal(object, 'Math') || (this.isGlobal(object, 'Number') && method !== 'prototype')) {
          return true;
        }
        if (this.isGlobal(object, 'Date') && method === 'now') {
          return true;
        }
        if (DATE_METHODS.has(method) && this.isDate(object)) {
          return true;
        }
        return NUMERIC_METHODS.has(method);
      }
      default:
        return false;
    }
  }

  /** True when a guard before `sink` proves the value for `context` (`./guards`). */
  private guarded(node: TSESTree.Node, context: HtmlContext, sink: TSESTree.Node): boolean {
    const proven = (guard: GuardContext): boolean => isProvenSafeValue(node, sink, guard, this.sourceCode);
    switch (context) {
      case 'text':
      case 'rcdata':
        return proven('html-text');
      case 'attr-dq':
      case 'attr-sq':
        return proven('html');
      case 'attr-unquoted':
        return proven('shell-word');
      case 'url-dq':
      case 'url-sq':
        return proven('html') && proven('path');
      case 'url-unquoted':
        return proven('shell-word') && proven('path');
      default:
        // A program, a style sheet, a tag: only a literal allowlist or a constant.
        return proven('command');
    }
  }

  /* ---- the verdict --------------------------------------------------- */

  /** True when `node`, written where `context` says, cannot carry markup or script. */
  safeIn(node: TSESTree.Node, context: HtmlContext, sink: TSESTree.Node, depth = 0): boolean {
    if (depth > MAX_DEPTH) {
      return false;
    }
    const inner = unwrap(node);
    if (this.isConstant(inner) || this.guarded(inner, context, sink) || this.shapeSafeIn(inner, context, sink, depth)) {
      return true;
    }
    // The value it holds exactly: an object property or array element, a
    // destructured literal, a callback's value (`./value-flow`).
    const next = flowStep(inner, sink, this.sourceCode);
    return next !== null && this.safeIn(next.node, context, next.sink, depth + 1);
  }

  /** {@link safeIn} by the shape of the expression itself. */
  private shapeSafeIn(inner: TSESTree.Node, context: HtmlContext, sink: TSESTree.Node, depth: number): boolean {
    switch (inner.type) {
      case AST_NODE_TYPES.ConditionalExpression:
        return this.safeIn(inner.consequent, context, sink, depth + 1) && this.safeIn(inner.alternate, context, sink, depth + 1);
      case AST_NODE_TYPES.LogicalExpression:
        // `a && b` writes `a` only when it is falsy: `false`, `0`, `''`, `null`, `undefined` or `NaN`.
        return (
          (inner.operator === '&&' || this.safeIn(inner.left, context, sink, depth + 1)) &&
          this.safeIn(inner.right, context, sink, depth + 1)
        );
      case AST_NODE_TYPES.TemplateLiteral: {
        // Author text between the parts may not change where they land.
        const plain = context === 'text' || context === 'rcdata' ? /^[^<&]*$/u : /^[^<>"'`&\s]*$/u;
        return (
          inner.quasis.every((quasi) => plain.test(quasi.value.cooked ?? '<')) &&
          inner.expressions.every((expression) => this.safeIn(expression, context, sink, depth + 1))
        );
      }
      case AST_NODE_TYPES.BinaryExpression:
        return (
          inner.operator === '+' &&
          this.safeIn(inner.left, context, sink, depth + 1) &&
          this.safeIn(inner.right, context, sink, depth + 1)
        );
      case AST_NODE_TYPES.Identifier: {
        const init = this.constInit(inner);
        return init !== null && this.safeIn(init, context, sink, depth + 1);
      }
      case AST_NODE_TYPES.CallExpression:
        return this.callSafeIn(inner, context, sink, depth);
      default:
        return false;
    }
  }

  private callSafeIn(call: TSESTree.CallExpression, context: HtmlContext, sink: TSESTree.Node, depth: number): boolean {
    const callee = unwrap(call.callee);
    const [first] = call.arguments;
    if (this.isGlobal(callee, 'String') && call.arguments.length === 1 && first?.type !== AST_NODE_TYPES.SpreadElement && first !== undefined) {
      return this.safeIn(first, context, sink, depth + 1);
    }
    if (callee.type === AST_NODE_TYPES.MemberExpression) {
      const method = propertyName(callee);
      if (method === 'replace' || method === 'replaceAll') {
        return this.chainSafeIn(call, context, sink, depth);
      }
      if (method === 'toString' && call.arguments.length === 0) {
        return this.safeIn(callee.object, context, sink, depth + 1);
      }
      // `'<li>'.concat(x, '</li>')` and `[a, b].join('')` build text like `+`.
      const pieces = stringPieces(call, this.sourceCode);
      if (pieces !== null) {
        return pieces.every((piece) => typeof piece === 'string' || this.safeIn(piece, context, sink, depth + 1));
      }
    }
    const encoding = this.encodingOf(call);
    if (encoding !== null && SAFE_IN[encoding].has(context)) {
      return true;
    }
    // An in-file helper: judged by what it returns.
    const fn = this.functionOf(callee);
    const returned = fn === null ? null : returnedExpression(fn);
    if (fn === null || returned === null) {
      return false;
    }
    const body = unwrap(returned);
    const index = fn.params.findIndex(
      (param) => param.type === AST_NODE_TYPES.Identifier && body.type === AST_NODE_TYPES.Identifier && param.name === body.name,
    );
    const arg = index === -1 ? undefined : call.arguments[index];
    if (index !== -1) {
      // A parameter written in the body (`const t = (s = other)`) no longer holds the argument.
      const param = fn.params[index];
      const variable = param?.type === AST_NODE_TYPES.Identifier ? this.variableOf(param) : null;
      if (variable === null || variable.references.some((reference) => reference.isWrite())) {
        return false;
      }
      return arg !== undefined && arg.type !== AST_NODE_TYPES.SpreadElement && this.safeIn(arg, context, sink, depth + 1);
    }
    return this.safeIn(returned, context, sink, depth + 1);
  }
}

/** The last part of a module path, quoted and without its extension: `'db` for `./db`, `../lib/db.js` and `./db/index`. */
function moduleWord(path: string): string {
  return `'${path.replace(/^node:|\.[cm]?[jt]sx?$/gu, '').replace(/\/(?:index)?$/u, '').split('/').at(-1) ?? path}`;
}

/** The keys an object pattern reads down to the name it binds (none for a rest), or null through an array pattern. */
function patternKeys(name: TSESTree.Node, pattern: TSESTree.Node): (string | null)[] | null {
  const keys: (string | null)[] = [];
  for (let node: TSESTree.Node | undefined = name; node !== pattern; node = node.parent) {
    if (node?.parent === undefined || node.parent.type === AST_NODE_TYPES.ArrayPattern) {
      return null;
    }
    keys.unshift(...(node.parent.type === AST_NODE_TYPES.Property ? [propertyKey(node.parent)] : []));
  }
  return keys;
}

/** The decorators of a parameter (on it, or on its default-value pattern) by name, with their arguments. */
function decoratorsOf(name: TSESTree.Node): { name: string; args: readonly TSESTree.Node[] }[] {
  const holders = name.parent?.type === AST_NODE_TYPES.AssignmentPattern ? [name, name.parent] : [name];
  return holders
    .flatMap((holder) => ('decorators' in holder && Array.isArray(holder.decorators) ? (holder.decorators as TSESTree.Decorator[]) : []))
    .map((decorator) => {
      const expression = unwrap(decorator.expression);
      const { callee, args } = expression.type === AST_NODE_TYPES.CallExpression ? { callee: unwrap(expression.callee), args: expression.arguments } : { callee: expression, args: [] };
      return { name: callee.type === AST_NODE_TYPES.Identifier ? callee.name : '', args };
    });
}

/** True when a word of a name or path is a reader word: `safeParse` and `./safe-parse` have `safe` and `parse`. */
function namesReader(name: string): boolean {
  const words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/gu) ?? [];
  return name === 'get' || words.some((word) => READER_WORDS.has(word.toLowerCase()));
}

const isLiteral = (node: TSESTree.Node): boolean => node.type === AST_NODE_TYPES.Literal;

/** True for `{ length }` or `{ length: n }` with no other key. */
function isLoneLength(pattern: TSESTree.Node): boolean {
  const [property, ...others] = pattern.type === AST_NODE_TYPES.ObjectPattern ? pattern.properties : [];
  return property?.type === AST_NODE_TYPES.Property && propertyKey(property) === 'length' && others.length === 0;
}

/** True when a use of a list can neither change it nor hand it on: a member read, `for...of`, a spread, a reading method. */
function onlyReadsList(node: TSESTree.Node): boolean {
  const use = outerOf(node);
  const parent = use.parent;
  if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === use) {
    const member = outerOf(parent);
    const user = member.parent;
    const run = user !== undefined && (('callee' in user && user.callee === member) || ('tag' in user && user.tag === member));
    // A list method hands its callback the list as the third argument.
    const keepsList = (arg: TSESTree.Node): boolean =>
      isLiteral(arg) || (arg.type === AST_NODE_TYPES.ArrowFunctionExpression && arg.params.length < 3 && arg.params.at(-1)?.type !== AST_NODE_TYPES.RestElement);
    return !isWriteTarget(parent) && (!run || (user.type === AST_NODE_TYPES.CallExpression && LIST_READS.has(propertyName(parent) ?? '') && user.arguments.every(keepsList)));
  }
  const listed = parent?.type === AST_NODE_TYPES.SpreadElement || (parent?.type === AST_NODE_TYPES.ForOfStatement && parent.right === use);
  return listed || (parent?.type === AST_NODE_TYPES.VariableDeclarator && isLoneLength(parent.id));
}

function squash(text: string): string {
  return text.replace(/\s+/gu, '');
}

/** True when `node` is the target of `Object.assign`, `Object.defineProperty` or a similar call that writes its members. */
function isObjectWrite(node: TSESTree.Node): boolean {
  const parent = node.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.arguments[0] !== node) {
    return false;
  }
  const callee = unwrap(parent.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const owner = unwrap(callee.object);
  if (owner.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const method = propertyName(callee) ?? '';
  return owner.name === 'Object' ? OBJECT_WRITES.has(method) : owner.name === 'Reflect' && REFLECT_WRITES.has(method);
}

const OBJECT_WRITES: ReadonlySet<string> = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
const REFLECT_WRITES: ReadonlySet<string> = new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf']);
/**
 * `Object.*` methods that read the object they are given and return nothing
 * through which its members can be replaced. `getPrototypeOf` and `create`
 * are left out: they return, or build on, an object its members are inherited
 * from. `freeze`, `seal` and `preventExtensions` are in `RETURNS_ARGUMENT`.
 */
const OBJECT_READS: ReadonlySet<string> = new Set([
  'keys',
  'values',
  'entries',
  'assign',
  'getOwnPropertyNames',
  'getOwnPropertySymbols',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'hasOwn',
  'is',
  'isFrozen',
  'isSealed',
  'isExtensible',
]);
/** `Object.*` methods that change no member and return their first argument: the result is the object itself. */
const RETURNS_ARGUMENT: ReadonlySet<string> = new Set(['freeze', 'seal', 'preventExtensions']);
/** `Reflect.*` methods that only read. `get` is left out: under `__proto__` it returns the prototype. */
const REFLECT_READS: ReadonlySet<string> = new Set(['has', 'ownKeys', 'isExtensible', 'getOwnPropertyDescriptor', 'preventExtensions']);
/** Reads whose result holds the members of the object, so a nested object is shared with it. */
const SHARING_READS: ReadonlySet<string> = new Set([
  'values',
  'entries',
  'assign',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
]);
/** Names of the global object, whose members are the global names. */
const GLOBAL_OBJECTS: readonly string[] = ['globalThis', 'window', 'self', 'global'];
/** The CommonJS names of a module's export object. */
const CJS_NAMES: ReadonlySet<string | null> = new Set(['module', 'exports']);
/**
 * Member names that reach past an object's own members: its prototype
 * (`__proto__`, `constructor.prototype`) or an accessor defined on it
 * (`__defineGetter__`, `__defineSetter__`).
 */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__']);
/** Unary operators that test an object without changing it or handing it to code. */
const PLAIN_TESTS: ReadonlySet<string> = new Set(['typeof', '!', 'void']);
/** Operators that compare or test an object without handing it to code. */
const PLAIN_COMPARISONS: ReadonlySet<string> = new Set(['===', '!==', '==', '!=', 'in', 'instanceof']);

/** Array and string methods whose result is always an array. */
const ARRAY_RESULTS: ReadonlySet<string> = new Set(['map', 'filter', 'split']);
/** `node` without TypeScript wrappers (`x as T`, `x!`); an `await` or `?.` is kept, since it changes what the value is. */
function peelTypes(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    current = current.expression;
  }
  return current;
}

/** The aliases a walk has followed, each with the rests of the path it was followed for. */
type SeenAliases = Map<Variable, Set<string>>;

/** A member the file reads or writes on the global object: its name (null when computed at run time) and where. */
interface GlobalMember {
  readonly name: string | null;
  readonly node: TSESTree.MemberExpression;
}

interface GlobalObjectUses {
  readonly members: readonly GlobalMember[];
  /** False when a use of the global object is not a member read, an alias or a plain test. */
  readonly read: boolean;
}

/** A member read or a destructuring key, by name (null when computed at run time or for a whole `this`). */
interface NamedAccess {
  readonly name: string | null;
  readonly node: TSESTree.Node;
}

interface FileFacts {
  readonly accesses: readonly NamedAccess[];
  /** How often the file writes each identifier, `this`, each string (`moduleWord`), as `[]` a computed key or `this` used whole, as `@()` a decorator other than a name given literals. */
  readonly words: ReadonlyMap<string, number>;
  /** Every word within a string or a fixed part of a template, other than an import path and an argument of a decorator. */
  readonly texts: ReadonlySet<string>;
  /** The file lists or copies the members of some object without naming them (`Object.values`, `for...in`, `{ ...x }`). */
  readonly enumerates: boolean;
  /** The file names `eval` or `Function`, or has a `with` statement. */
  readonly dynamicCode: boolean;
  /** The file loads a module that may be itself: a relative path that resolves to it, or one computed at run time. */
  readonly selfLoad: boolean;
  /** The file reads the module registry: a member of `require`, `require` used whole, or a member of `module` other than `exports`. */
  readonly moduleRegistry: boolean;
  /** The file writes a member directly through an imported or required binding (`other.utils.escapeHtml = f`). */
  readonly importWrites: boolean;
  /** The file uses `this` outside every function and class, where it may be the global object or the export object. */
  readonly outerThis: boolean;
  /** The module specifiers the file imports or requires by a fixed name. */
  readonly loaded: ReadonlySet<string>;
  /** The file loads a module whose name is computed at run time. */
  readonly loadsUnknown: boolean;
  /** The file has an `import()` expression, whose result is a module namespace handed to code. */
  readonly dynamicImport: boolean;
}

/** True when `node` sits in a function that has its own `this`, or in a class. */
function insideFunction(node: TSESTree.Node): boolean {
  // The parent of `Program` is null at run time.
  for (let parent: TSESTree.Node | null | undefined = node.parent; parent != null; parent = parent.parent) {
    if (
      parent.type === AST_NODE_TYPES.FunctionDeclaration ||
      parent.type === AST_NODE_TYPES.FunctionExpression ||
      parent.type === AST_NODE_TYPES.ClassBody
    ) {
      return true;
    }
  }
  return false;
}

/** `Object.*` / `Reflect.*` methods that list, copy or look up the members of an object without naming them in the source. */
const ENUMERATING_READS: ReadonlySet<string> = new Set([
  'values',
  'entries',
  'keys',
  'assign',
  'getOwnPropertyNames',
  'getOwnPropertySymbols',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'ownKeys',
  'get',
]);

/** True for `Object.assign(target, { ... })` whose every source is an object literal: nothing is copied from an object held elsewhere. */
function copiesLiterals(callee: TSESTree.MemberExpression): boolean {
  const call = callee.parent;
  return (
    propertyName(callee) === 'assign' &&
    call.type === AST_NODE_TYPES.CallExpression &&
    call.callee === callee &&
    call.arguments.length > 0 &&
    call.arguments.slice(1).every((arg) => arg.type !== AST_NODE_TYPES.SpreadElement && unwrap(arg).type === AST_NODE_TYPES.ObjectExpression)
  );
}

/** True when a module specifier names `filename` itself: a relative path to it, with or without its extension, or to its folder for an index file. */
function loadsFile(specifier: string, filename: string): boolean {
  if (!specifier.startsWith('.')) {
    return false;
  }
  const bare = (file: string): string => file.replace(/\.[cm]?[jt]sx?$/u, '');
  const self = bare(path.resolve(filename));
  const target = bare(path.resolve(path.dirname(filename), specifier));
  return target === self || (path.basename(self) === 'index' && target === path.dirname(self));
}

/** The name a chain of fixed, own member reads starts from and its keys (`app.locals.utils`), else null. */
function memberChain(node: TSESTree.MemberExpression): { root: TSESTree.Identifier; keys: string[] } | null {
  const keys: string[] = [];
  let current: TSESTree.Node = node;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    const key = propertyName(current);
    if (key === null || PROTOTYPE_KEYS.has(key)) {
      return null;
    }
    keys.unshift(key);
    current = unwrap(current.object);
  }
  return current.type === AST_NODE_TYPES.Identifier ? { root: current, keys } : null;
}

/** `node` with the type-only wrappers around it (`x as T`, `x!`). */
function outerOf(node: TSESTree.Node): TSESTree.Node {
  let outer = node;
  while (outer.parent !== undefined && TYPE_WRAPPERS.has(outer.parent.type)) {
    outer = outer.parent;
  }
  return outer;
}

const TYPE_WRAPPERS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSSatisfiesExpression,
  AST_NODE_TYPES.TSTypeAssertion,
]);

/**
 * True when `node` is written: assigned (also as a destructuring target, at any
 * depth: `[a.b] = ...`, `({ x: a.b = d } = ...)`), updated, deleted or a loop target.
 */
export function isWriteTarget(node: TSESTree.Node): boolean {
  let target = node;
  while (target.parent !== undefined && TYPE_WRAPPERS.has(target.parent.type)) {
    target = target.parent;
  }
  const parent = target.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return parent.left === target;
    case AST_NODE_TYPES.UpdateExpression:
    case AST_NODE_TYPES.ArrayPattern:
      return true;
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === 'delete';
    case AST_NODE_TYPES.RestElement:
      return parent.argument === target;
    case AST_NODE_TYPES.Property:
      return parent.value === target && parent.parent.type === AST_NODE_TYPES.ObjectPattern;
    default:
      return false;
  }
}
