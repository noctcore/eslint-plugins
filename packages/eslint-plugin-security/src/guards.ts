import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { publicSuffixLabels } from './public-suffixes';
import { isGivenByRequest, type StringProofs, upstreamMembers } from './raw-evidence';
import { rawChangeBefore } from './raw-values';
import { MUTATING_METHODS, onlyReadsArguments } from './reading-calls';
import { ALWAYS, eitherReach, NEVER, passesCheck, type Reach, reachOf } from './run-order';
import { withMayShadow } from './utils';
import {
  type FlowStep,
  flowStep,
  flowSteps,
  isImmediateCallback,
  isConstBinding,
  isReachableElsewhere,
  isScriptGlobal,
  localFunction,
  mayAddThen,
  neverReassigned,
  propertyKey,
  stringPieces,
  takenAt,
} from './value-flow';

/*
 * Proof that a runtime value is harmless at a sink, read from the code around
 * the sink. Shared by the injection rules (shell, path, HTML) and the URL rules
 * (redirect, fetch).
 *
 * A value is proven when the function checked it and gave up otherwise, before
 * the sink runs:
 *
 *   if (!ALLOWED.includes(sort)) return res.status(400).end();
 *   exec(`ls --sort ${sort}`);
 *
 * The check must be one the rule can read: an allowlist of literals
 * (`includes` / `has` / `===`), or a regex that is anchored at both ends and
 * whose every character is harmless in the sink's context. "Gave up" means an
 * `if` whose branch ends in `return`, `throw`, `break` or `continue`, before the
 * sink in an enclosing block of the same function, or an `if (check) { ...sink... }`
 * around it. The search stops at the first enclosing function, so a check
 * outside a callback or a hoisted function does not count inside it. Every
 * write to the checked binding must come before the check, and no nested
 * function may write it at all, so it cannot change after the check; a binding
 * declared outside the checking function must never be written after its
 * declaration. Changes through an alias or `Object.assign` count as writes. A
 * request field may be an array, which a regex reads as text and any code it
 * is handed to can change, so for one of those a call between the check and the
 * use also ends the proof (see `heldUnchanged`), unless `typeof x === 'string'`
 * or the like was checked too. An
 * allowlist counts only when it never changes: a `const` array or `Set` of
 * literals, not exported, whose every use is an `includes` / `has` call (or,
 * for an array, `new Set(list)`). `const` aliases (`const safe = checked`) and
 * the global `String(x)` are seen through. A check may also be made on a value
 * that holds the checked binding through exact moves (`const relay = x;
 * if (!re.test(relay)) return`, see `carriesSubject`), when no binding on the
 * way is ever written again.
 *
 * A URL is host-pinned when `new URL(url).hostname` (or `.host` / `.origin`) was
 * read into a binding and that binding passed an allowlist the same way, with
 * a regex that ends in a literal domain (`^(app|docs)\.example\.com$`).
 */

/**
 * Characters a shell value must not start with: a leading `-` turns the value
 * into an option (argument injection, CWE-88), and so does a leading `+` for
 * some tools (`dig +short`, `set +x`, `sort +1`, `more +/pattern`); a leading
 * `#` comments out the rest of the line.
 */
const SHELL_LEADING = '-+#';

/**
 * Where a value lands, which decides the characters a regex may admit.
 * `shell-word` is a shell value glued to text before it in the same word
 * (`--author=${x}`), where a leading `-`, `+` or `#` is not an option or a comment.
 * `shell-path` is a shell word glued right after a `/` (`/srv/${x}`), a path
 * segment that must not be `.`, `..` or `/` either, and may hold a `/` only
 * when it holds no `.` and does not start with one, so it cannot climb out
 * (`../../etc`, `a/..`) or name the directory itself (`//`).
 * `command` is a shell value in the program-name position, which no regex or
 * schema pattern proves, only a literal allowlist or a constant.
 * `html` is a value inside an HTML attribute or element; `html-text` is a value
 * in element text only, where nothing but `<` and `&` starts markup.
 */
export type GuardContext =
  | 'shell'
  | 'shell-word'
  | 'shell-path'
  | 'command'
  | 'html'
  | 'html-text'
  | 'path';

const SHELL_UNSAFE = ';&|$`()<>{}[]*?!~%\'"\\^\n\r \t\v\f';
/** Characters each context must never receive from a value it cannot see. */
const UNSAFE_CHARACTERS: Readonly<Record<GuardContext, string>> = {
  // Command separators, substitution, quoting, redirection, globbing,
  // escapes and whitespace (which splits one value into several arguments).
  // On Windows, Node runs the command through `cmd.exe`, which expands
  // `%VAR%` anywhere in a word (and `!VAR!` with delayed expansion) before
  // it reads `&` or `|`, and takes `^` as its escape.
  // A leading `-`, `+` or `#` is refused apart (see `SHELL_LEADING`).
  shell: SHELL_UNSAFE,
  'shell-word': SHELL_UNSAFE,
  'shell-path': SHELL_UNSAFE,
  command: SHELL_UNSAFE,
  html: '<>&"\'`',
  'html-text': '<&',
  // Separators (and a drive letter's `:`) are what move a path elsewhere.
  path: '/\\:\0',
};

const MAX_DEPTH = 8;

type SourceCode = Readonly<TSESLint.SourceCode>;
type Variable = TSESLint.Scope.Variable;
type Scope = TSESLint.Scope.Scope;
type Reference = TSESLint.Scope.Reference;

// ---------------------------------------------------------------------------
// Regex analysis
// ---------------------------------------------------------------------------

/** The characters a `\` escape stands for, or null when it is not a fixed set. */
function escapeCharacters(letter: string): string | null {
  switch (letter) {
    case 'd':
      return '0123456789';
    case 'w':
      return 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_';
    case 's':
      return ' \t\n\r\v\f\u00a0\u2028\u2029\ufeff';
    case 't':
      return '\t';
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 'v':
      return '\v';
    case 'f':
      return '\f';
    default:
      // A punctuation escape (`\.`, `\-`, `\/`) is that character. Letters and
      // digits (`\S`, `\W`, `\b`, `\x41`, `\1`, `\p{L}`) are classes,
      // assertions or code points this reader does not expand.
      return /[a-z0-9]/iu.test(letter) ? null : letter;
  }
}

interface RegexToken {
  readonly kind: 'chars' | 'any' | 'open' | 'close' | 'alt' | 'quantifier' | 'anchor' | 'unknown';
  /** For `chars`: every character the token can consume. */
  readonly chars?: string;
  /** For `chars`: a single literal character, as written. */
  readonly literal?: boolean;
  /** For `quantifier`: true when it allows zero repetitions (`*`, `?`, `{0,n}`). */
  readonly optional?: boolean;
}

/** A `\xHH` or `\uHHHH` escape at `index`: the character and the escape's length. */
function hexEscape(text: string, index: number): { char: string; length: number } | null {
  const match = /^\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4}))/u.exec(text.slice(index));
  if (match === null) {
    return null;
  }
  return {
    char: String.fromCodePoint(Number.parseInt(match[1] ?? match[2] ?? '', 16)),
    length: match[0].length,
  };
}

/** Splits a pattern into tokens; null for syntax this reader does not handle. */
/**
 * Unicode property escapes that admit only letters, marks or digits, never
 * ASCII punctuation or whitespace. Read with the `u` flag only.
 */
const LETTER_PROPERTIES: ReadonlySet<string> = new Set([
  'L',
  'Letter',
  'Lu',
  'Ll',
  'Lt',
  'Lm',
  'Lo',
  'M',
  'Mark',
  'Mn',
  'Mc',
  'N',
  'Number',
  'Nd',
  'Alphabetic',
  'Alpha',
  'Script=Latin',
  'sc=Latin',
]);

/**
 * For `\p{Letter}`-style escapes at `index` (with the `u` flag), the
 * characters it stands for (a letter, as a representative: none of these is
 * unsafe anywhere) and its length; null for other escapes.
 */
function propertyEscape(
  text: string,
  index: number,
  unicode: boolean,
): { chars: string; length: number } | null {
  if (!unicode || !text.startsWith('\\p{', index)) {
    return null;
  }
  const close = text.indexOf('}', index);
  if (close === -1 || !LETTER_PROPERTIES.has(text.slice(index + 3, close))) {
    return null;
  }
  return { chars: 'a', length: close + 1 - index };
}

/** A `{n}` or `{n,m}` count whose lower bound is zero, however many zeros it is written with. */
const OPTIONAL_COUNT = /^\{0+(?:,\d*)?\}/u;

function tokenize(pattern: string, unicode = false): RegexToken[] | null {
  const tokens: RegexToken[] = [];
  let i = 0;
  while (i < pattern.length) {
    const char = pattern.charAt(i);
    if (char === '\\') {
      const property = propertyEscape(pattern, i, unicode);
      if (property !== null) {
        tokens.push({ kind: 'chars', chars: property.chars });
        i += property.length;
        continue;
      }
      const hex = hexEscape(pattern, i);
      if (hex !== null) {
        tokens.push({ kind: 'chars', chars: hex.char, literal: true });
        i += hex.length;
        continue;
      }
      const chars = escapeCharacters(pattern.charAt(i + 1));
      if (chars === null) {
        return null;
      }
      tokens.push({ kind: 'chars', chars, literal: chars.length === 1 });
      i += 2;
    } else if (char === '[') {
      const end = classEnd(pattern, i);
      if (end === -1) {
        return null;
      }
      const chars = classCharacters(pattern.slice(i + 1, end), unicode);
      if (chars === null) {
        return null;
      }
      tokens.push({ kind: 'chars', chars });
      i = end + 1;
    } else if (char === '(') {
      if (pattern.startsWith('(?:', i)) {
        i += 3;
      } else if (pattern.startsWith('(?<', i) && !/^\(\?<[=!]/u.test(pattern.slice(i))) {
        const close = pattern.indexOf('>', i);
        if (close === -1) {
          return null;
        }
        i = close + 1;
      } else if (pattern.startsWith('(?', i)) {
        // Lookarounds and modifiers: not read.
        return null;
      } else {
        i += 1;
      }
      tokens.push({ kind: 'open' });
    } else if (char === ')') {
      tokens.push({ kind: 'close' });
      i += 1;
    } else if (char === '|') {
      tokens.push({ kind: 'alt' });
      i += 1;
    } else if (char === '*' || char === '+' || char === '?') {
      tokens.push({ kind: 'quantifier', optional: char !== '+' });
      i += 1;
    } else if (char === '{') {
      const match = /^\{\d+(,\d*)?\}/u.exec(pattern.slice(i));
      if (match === null) {
        tokens.push({ kind: 'chars', chars: '{', literal: true });
        i += 1;
      } else {
        // `{0}`, `{00}` and `{0,n}` all allow zero repetitions.
        tokens.push({ kind: 'quantifier', optional: OPTIONAL_COUNT.test(match[0]) });
        i += match[0].length;
      }
    } else if (char === '.') {
      tokens.push({ kind: 'any' });
      i += 1;
    } else if (char === '^' || char === '$') {
      tokens.push({ kind: 'anchor', chars: char });
      i += 1;
    } else {
      tokens.push({ kind: 'chars', chars: char, literal: true });
      i += 1;
    }
  }
  return tokens;
}

/**
 * Index of the `]` closing the class that opens at `start`, or -1. In
 * JavaScript `[]` is an empty class and `[^]` matches anything; a leading `]`
 * does not belong to the class as it does in PCRE.
 */
function classEnd(pattern: string, start: number): number {
  let i = start + 1;
  while (i < pattern.length) {
    const char = pattern.charAt(i);
    if (char === '\\') {
      i += 2;
      continue;
    }
    if (char === ']') {
      return i;
    }
    i += 1;
  }
  return -1;
}

/** Every character a class body admits, or null for a negated or unread class. */
function classCharacters(body: string, unicode = false): string | null {
  if (body.startsWith('^')) {
    return null;
  }
  const singles: string[] = [];
  let i = 0;
  while (i < body.length) {
    let first: string;
    const property = propertyEscape(body, i, unicode);
    if (property !== null) {
      singles.push(property.chars);
      i += property.length;
      continue;
    }
    const hex = hexEscape(body, i);
    if (hex !== null) {
      first = hex.char;
      i += hex.length;
    } else if (body.charAt(i) === '\\') {
      const chars = escapeCharacters(body.charAt(i + 1));
      if (chars === null) {
        return null;
      }
      i += 2;
      if (chars.length !== 1) {
        singles.push(chars);
        continue;
      }
      first = chars;
    } else {
      first = body.charAt(i);
      i += 1;
    }
    if (body.charAt(i) === '-' && i + 1 < body.length) {
      let last: string;
      const lastHex = hexEscape(body, i + 1);
      if (lastHex !== null) {
        last = lastHex.char;
        i += 1 + lastHex.length;
      } else if (body.charAt(i + 1) === '\\') {
        const chars = escapeCharacters(body.charAt(i + 2));
        if (chars?.length !== 1) {
          return null;
        }
        last = chars;
        i += 3;
      } else {
        last = body.charAt(i + 1);
        i += 2;
      }
      singles.push(expandRange(first, last));
      continue;
    }
    singles.push(first);
  }
  return singles.join('');
}

/**
 * The characters of a range, kept to what matters: the range is expanded only
 * through the printable ASCII block plus the control characters, and any range
 * reaching past `~` is marked with every unsafe character.
 */
function expandRange(first: string, last: string): string {
  const from = first.codePointAt(0) ?? 0;
  const to = last.codePointAt(0) ?? 0;
  let out = '';
  for (let code = from; code <= Math.min(to, 0x7e); code += 1) {
    out += String.fromCodePoint(code);
  }
  if (to > 0x7e) {
    out += Object.values(UNSAFE_CHARACTERS).join('');
  }
  return out;
}

/** The pattern's tokens without its `^` and `$`, or null when it is not anchored at both ends. */
function anchoredBody(pattern: string, flags: string): RegexToken[] | null {
  if (flags.includes('m') || flags.includes('v')) {
    return null;
  }
  const tokens = tokenize(pattern, flags.includes('u'));
  if (tokens === null || tokens.length < 2) {
    return null;
  }
  const first = tokens[0];
  const last = tokens.at(-1);
  if (
    first?.kind !== 'anchor' ||
    first.chars !== '^' ||
    last?.kind !== 'anchor' ||
    last.chars !== '$'
  ) {
    return null;
  }
  const body = tokens.slice(1, -1);
  let depth = 0;
  for (const token of body) {
    if (token.kind === 'open') {
      depth += 1;
    } else if (token.kind === 'close') {
      depth -= 1;
    } else if (token.kind === 'anchor' || (token.kind === 'alt' && depth === 0)) {
      // `^a|b$` anchors each side once; a `^` or `$` inside is not read.
      return null;
    }
  }
  return depth === 0 ? body : null;
}

/**
 * Whole values a context must never receive, whatever their characters. An
 * empty shell value drops out of the command (`rm -rf /srv/${x}` with `x = ''`
 * removes `/srv/`, and an empty unquoted argument shifts the ones after it); a
 * path segment of `.`, `..` or `/` (or empty) names the directory itself or its parent.
 */
const FORBIDDEN_VALUES: Readonly<Record<GuardContext, readonly string[]>> = {
  shell: [''],
  'shell-word': [''],
  'shell-path': ['', '.', '..', '/'],
  command: [''],
  html: [],
  'html-text': [],
  path: ['', '.', '..'],
};

/**
 * True when the regex accepts one of `values`, tried on the compiled regex
 * itself (without `g` or `y`, which would make the test depend on
 * `lastIndex`). A pattern that does not compile here counts as accepting.
 */
function matchesAny(pattern: string, flags: string, values: readonly string[]): boolean {
  if (values.length === 0) {
    return false;
  }
  try {
    const regex = new RegExp(pattern, flags.replace(/[gy]/gu, ''));
    return values.some((value) => regex.test(value));
  } catch {
    return true;
  }
}

/**
 * True when every string the regex accepts is made only of characters that are
 * harmless in `context`: anchored `^...$`, no `m` flag, no `.`, and no class or
 * escape that admits an unsafe character.
 */
export function regexAdmitsOnlySafe(
  pattern: string,
  flags: string,
  context: GuardContext,
): boolean {
  if (context === 'command') {
    // A program name is proven only by a literal allowlist: any regex that
    // admits `reboot` or `sh` lets the requester pick the program.
    return false;
  }
  const body = anchoredBody(pattern, flags);
  if (body === null) {
    return false;
  }
  const unsafe = UNSAFE_CHARACTERS[context];
  const admitsOnlySafe = body.every(
    (token) =>
      token.kind !== 'any' &&
      token.kind !== 'unknown' &&
      (token.kind !== 'chars' || ![...(token.chars ?? '')].some((char) => unsafe.includes(char))),
  );
  if (!admitsOnlySafe || matchesAny(pattern, flags, FORBIDDEN_VALUES[context])) {
    return false;
  }
  if (context === 'shell-path') {
    // A segment that holds `/` must hold no `.` (`../../etc`, `a/..`) and must
    // not start with `/` (`//` names the directory itself).
    return !admitsAny(body, '/') || (!admitsAny(body, '.') && !leadsWithAny(body, '/'));
  }
  return context !== 'shell' || !admitsAny(body, SHELL_LEADING) || !leadsWithAny(body, SHELL_LEADING);
}

/** True when some character token of the body can consume one of `chars`. */
function admitsAny(body: readonly RegexToken[], chars: string): boolean {
  return body.some(
    (token) => token.kind === 'chars' && [...(token.chars ?? '')].some((c) => chars.includes(c)),
  );
}

/** True when the body can start with one of `chars`, or its start is not a plain run of characters. */
function leadsWithAny(body: readonly RegexToken[], chars: string): boolean {
  const first = firstCharacters(body);
  return first === null || [...first].some((char) => chars.includes(char));
}

/**
 * Every character an anchored body can start with, or null when its start is
 * not a plain run of character tokens (a group or an alternation).
 */
function firstCharacters(body: readonly RegexToken[]): string | null {
  let chars = '';
  let i = 0;
  while (i < body.length) {
    const token = body[i];
    if (token?.kind !== 'chars') {
      return null;
    }
    chars += token.chars ?? '';
    const next = body[i + 1];
    if (next?.kind !== 'quantifier' || next.optional !== true) {
      return chars;
    }
    i += 2;
  }
  return chars;
}

/**
 * True when the regex can only accept host names under a literal domain of at
 * least two labels: anchored `^...$`, no `m` flag, no `.` wildcard, and every
 * way it can end is that domain, right after `^`, a literal `\.`, a group whose
 * every alternative ends in a literal `\.` (`^(?:[a-z0-9-]+\.)*example\.com$`)
 * or a literal `://`. `^[a-z0-9.-]*example\.com$` (which accepts
 * `evilexample.com`) and `^[a-z]+\.com$` (any `.com` host) do not count. A
 * domain that ends in a common public suffix (`vercel.app`, `github.io`,
 * `co.uk`, see `./public-suffixes`) needs one more literal label than the
 * suffix: anyone can register `evil.vercel.app`.
 */
export function regexPinsHost(pattern: string, flags: string): boolean {
  const body = anchoredBody(pattern, flags);
  if (body === null || body.some((token) => token.kind === 'any')) {
    return false;
  }
  return endsWithLiteralDomain(body);
}

/** The index of the `open` token matching the `close` at `close`, else -1. */
function matchingOpen(tokens: readonly RegexToken[], close: number): number {
  let depth = 0;
  for (let i = close; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token?.kind === 'close') {
      depth += 1;
    } else if (token?.kind === 'open') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function isLiteral(token: RegexToken | undefined, char: string): boolean {
  return token?.kind === 'chars' && token.literal === true && token.chars === char;
}

/** True when every alternative of the group `tokens[open..close]` ends in a literal `.`. */
function groupEndsInDot(tokens: readonly RegexToken[], open: number, close: number): boolean {
  return splitAlternatives(tokens.slice(open + 1, close)).every((alternative) =>
    isLiteral(alternative.at(-1), '.'),
  );
}

/**
 * True when the text matched before `tokens[end]` always ends a label: the
 * start of the body (`^`), a literal `.`, a group whose every alternative ends
 * in a literal `.` (when the group or the `.` is optional, the same must hold
 * before it), or a literal `://`. The host of an origin starts after `://`;
 * a `hostname` or `host` never holds `://`, so a regex with one accepts no
 * value of theirs and the check it guards always fails.
 */
function labelBoundaryBefore(tokens: readonly RegexToken[], end: number): boolean {
  if (end === 0) {
    return true;
  }
  const previous = tokens[end - 1];
  if (isLiteral(previous, '.')) {
    return true;
  }
  if (previous?.kind === 'close') {
    const open = matchingOpen(tokens, end - 1);
    return open !== -1 && groupEndsInDot(tokens, open, end - 1);
  }
  if (previous?.kind === 'quantifier') {
    const atom = tokens[end - 2];
    let atomStart = end - 2;
    if (atom?.kind === 'close') {
      atomStart = matchingOpen(tokens, end - 2);
      if (atomStart === -1 || !groupEndsInDot(tokens, atomStart, end - 2)) {
        return false;
      }
    } else if (!isLiteral(atom, '.')) {
      return false;
    }
    return previous.optional !== true || labelBoundaryBefore(tokens, atomStart);
  }
  return (
    isLiteral(previous, '/') && isLiteral(tokens[end - 2], '/') && isLiteral(tokens[end - 3], ':')
  );
}

function endsWithLiteralDomain(tokens: readonly RegexToken[]): boolean {
  const last = tokens.at(-1);
  if (last?.kind === 'close') {
    // A group at the end: each alternative, read after what comes before the group.
    const open = matchingOpen(tokens, tokens.length - 1);
    if (open === -1) {
      return false;
    }
    const before = tokens.slice(0, open);
    return splitAlternatives(tokens.slice(open + 1, -1)).every((alternative) =>
      endsWithLiteralDomain([...before, ...alternative]),
    );
  }
  // Walk back over literal label characters and dots: the literal domain.
  let start = tokens.length;
  let domain = '';
  while (start > 0) {
    const token = tokens[start - 1];
    if (
      token?.kind !== 'chars' ||
      token.literal !== true ||
      !/^[a-z0-9.-]$/iu.test(token.chars ?? '')
    ) {
      break;
    }
    domain = (token.chars ?? '') + domain;
    start -= 1;
  }
  // A leading `.` after something else is itself the label boundary.
  const bounded = (start > 0 && domain.startsWith('.')) || labelBoundaryBefore(tokens, start);
  const labels = (domain.startsWith('.') ? domain.slice(1) : domain).split('.');
  return (
    bounded &&
    !(start === 0 && domain.startsWith('.')) &&
    labels.length >= 2 &&
    labels.length > publicSuffixLabels(labels.join('.')) &&
    labels.every((label) => label !== '')
  );
}

function splitAlternatives(tokens: readonly RegexToken[]): RegexToken[][] {
  const alternatives: RegexToken[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'open') {
      depth += 1;
    } else if (token.kind === 'close') {
      depth -= 1;
    }
    if (token.kind === 'alt' && depth === 0) {
      alternatives.push([]);
    } else {
      alternatives.at(-1)?.push(token);
    }
  }
  return alternatives;
}

// ---------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------

/**
 * Peels type wrappers and `await`. `await` is peeled only when this file cannot
 * add `then` to a prototype (`mayAddThen`): otherwise the awaited value is
 * whatever that `then` resolves, not the expression that was written.
 */
function unwrap(node: TSESTree.Node, sourceCode?: SourceCode): TSESTree.Node {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSTypeAssertion ||
    current.type === AST_NODE_TYPES.AwaitExpression
  ) {
    if (current.type === AST_NODE_TYPES.AwaitExpression) {
      if (sourceCode !== undefined && mayAddThen(sourceCode)) {
        return current;
      }
      current = current.argument;
      continue;
    }
    current = current.expression;
  }
  return current;
}

/**
 * Peels wrappers that keep a string's characters: `String(x)` and a template
 * holding only `${x}`.
 */
export function peelStringWrappers(node: TSESTree.Node, sourceCode?: SourceCode): TSESTree.Node {
  let current = unwrap(node, sourceCode);
  for (;;) {
    if (
      current.type === AST_NODE_TYPES.CallExpression &&
      current.callee.type === AST_NODE_TYPES.Identifier &&
      current.callee.name === 'String' &&
      (sourceCode === undefined || isGlobal(current.callee, 'String', sourceCode)) &&
      current.arguments.length === 1 &&
      current.arguments[0]?.type !== AST_NODE_TYPES.SpreadElement
    ) {
      current = unwrap(current.arguments[0] as TSESTree.Node, sourceCode);
    } else if (
      current.type === AST_NODE_TYPES.TemplateLiteral &&
      current.expressions.length === 1 &&
      current.quasis.every((quasi) => quasi.value.cooked === '')
    ) {
      current = unwrap(current.expressions[0] as TSESTree.Node, sourceCode);
    } else {
      return current;
    }
  }
}

/** The binding a name reads, as far as a scope lookup can tell. */
function lookUp(node: TSESTree.Identifier, sourceCode: SourceCode): Variable | null {
  return findVariable(sourceCode.getScope(node), node);
}

/**
 * The binding a name reads, or null when a `with` object may stand in for it
 * (see `withMayShadow`): nothing proven about the binding then holds for the
 * read. Every proof here starts from this, so null always means "not proven".
 */
function variableOf(node: TSESTree.Identifier, sourceCode: SourceCode): Variable | null {
  const variable = lookUp(node, sourceCode);
  return variable === null || withMayShadow(node, variable) ? null : variable;
}

/** True when `node` names the global `name`: no local binding and no `with` object can hide it. */
function isGlobal(node: TSESTree.Node, name: string, sourceCode: SourceCode): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier || node.name !== name) {
    return false;
  }
  const variable = lookUp(node, sourceCode);
  return (variable === null || variable.defs.length === 0) && !withMayShadow(node, variable);
}

/** The variable a subject expression reads, through `String(x)` and `${x}`. */
function subjectVariable(node: TSESTree.Node, sourceCode: SourceCode): Variable | null {
  const inner = peelStringWrappers(node, sourceCode);
  return inner.type === AST_NODE_TYPES.Identifier ? variableOf(inner, sourceCode) : null;
}

/**
 * True when every write to `variable` ends at or before `position`, and no
 * function nested in the one that declares it writes it: such a write runs
 * whenever the function is called, which source order does not tell.
 *
 * `scope` is the function scope the check and the sink run in. When it is not
 * the one that declares the binding (a closure reads an outer `let`), the
 * check's function can run at any point of its parent's run: hoisted above the
 * writes, or resumed after an `await` while the parent writes again. Source
 * order then says nothing, so the binding must never change after its `let` or
 * `const` declaration (a `var` can be read before its initializer runs). In a
 * sloppy-mode function, `arguments[0] = y` writes the first parameter, so a
 * parameter of a function that uses `arguments` is never taken as unchanged.
 *
 * `sink`, when given, is the call that uses the value: handing the binding to
 * it as a direct argument (`fetch(u)`) is the use itself, not a change made
 * before it, since the arguments are read before the callee runs. With
 * `sourceCode`, an argument that holds the binding through exact moves
 * counts the same (see `isSinkArgument`).
 */
function writtenOnlyBefore(
  variable: Variable,
  position: number,
  scope: Scope | null,
  sink?: TSESTree.Node,
  sourceCode?: SourceCode,
): boolean {
  const home = variable.scope.variableScope;
  // A global the config declares writable has no declaration in the file:
  // any other script can reassign it, across an `await` for instance. So can
  // a `let`, `var` or function a classic script declares at its top level.
  if (
    variable.defs.length === 0 ||
    argumentsAliased(variable) ||
    (isScriptGlobal(variable) && !isConstBinding(variable))
  ) {
    return false;
  }
  // A direct `eval(s)` can assign any binding in reach, so it counts as a
  // write of this one at the place it runs.
  const evals = directEvalCalls(variable);
  if (scope !== home) {
    const def = variable.defs[0];
    const declaredOnce = def?.type !== 'Variable' || def.parent.kind !== 'var';
    return (
      evals.length === 0 &&
      variable.references.every(
        (reference) =>
          (!reference.isWrite() || (reference.init === true && declaredOnce)) &&
          (isSinkArgument(reference, sink, sourceCode) || contentChanges(reference)?.length === 0),
      )
    );
  }
  const before = (reference: Reference): boolean =>
    reference.from.variableScope === home && reference.identifier.range[1] <= position;
  if (!evals.every(before)) {
    return false;
  }
  return variable.references.every((reference) => {
    if (reference.isWrite() && !before(reference)) {
      return false;
    }
    if (isSinkArgument(reference, sink, sourceCode)) {
      return true;
    }
    const changes = contentChanges(reference);
    return changes !== null && changes.every(before);
  });
}

/**
 * True when the reference is read as a direct argument of the sink call, or
 * as an element of an array literal spread into it (`fetch(...[u])`). With
 * `sourceCode`, also when an argument of the sink holds it through exact
 * moves (`fetch(forward(u))`, `holder.value`, a callback's value; see
 * `./value-flow`) and each binding on the way is read only there, so the
 * value reaches nothing else that could change it.
 */
function isSinkArgument(
  reference: Reference,
  sink: TSESTree.Node | undefined,
  sourceCode?: SourceCode,
): boolean {
  const direct = reference.identifier.parent;
  const parent =
    direct?.type === AST_NODE_TYPES.ArrayExpression &&
    direct.parent.type === AST_NODE_TYPES.SpreadElement &&
    direct.parent.argument === direct
      ? direct.parent.parent
      : direct;
  if (
    sink === undefined ||
    reference.isWrite() ||
    (sink.type !== AST_NODE_TYPES.CallExpression && sink.type !== AST_NODE_TYPES.NewExpression)
  ) {
    return false;
  }
  if (parent === sink && sink.callee !== reference.identifier) {
    return true;
  }
  if (sourceCode === undefined) {
    return false;
  }
  return sink.arguments.some((arg) => {
    for (const step of flowSteps(arg, sink, sourceCode)) {
      if (step.node === reference.identifier) {
        return true;
      }
      if (!readOnlyHere(step.node, sourceCode)) {
        return false;
      }
    }
    return false;
  });
}

/**
 * True when the binding a carrier expression reads (`relay`, `holder` in
 * `holder.value`) is read at this one place and nowhere else.
 */
function readOnlyHere(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  let current = unwrap(node);
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    current = unwrap(current.object);
  }
  if (current.type !== AST_NODE_TYPES.Identifier) {
    return true;
  }
  const variable = variableOf(current, sourceCode);
  return variable !== null && variable.references.filter((reference) => reference.isRead()).length === 1;
}

/**
 * Per global scope: the references named `eval`, in the order `directEvalCalls`
 * filters them. The scope manager is final before any rule runs, so `through`
 * and `set` no longer change, and the list is only ever read.
 */
const EVAL_NAMED = new WeakMap<Scope, readonly Reference[]>();

/**
 * The direct `eval(...)` calls inside the function (or program) that declares
 * `variable`, nested functions included: the global `eval` called by name,
 * which runs in the caller's scope and can assign its bindings, even in
 * strict code.
 */
function directEvalCalls(variable: Variable): Reference[] {
  let global: Scope = variable.scope;
  while (global.upper !== null) {
    global = global.upper;
  }
  const [start, end] = variable.scope.variableScope.block.range;
  let named = EVAL_NAMED.get(global);
  if (named === undefined) {
    named = [...global.through, ...(global.set.get('eval')?.references ?? [])].filter(
      (reference) =>
        reference.identifier.type === AST_NODE_TYPES.Identifier &&
        reference.identifier.name === 'eval',
    );
    EVAL_NAMED.set(global, named);
  }
  return named.filter(
    (reference) => {
      const id = reference.identifier;
      // `eval!(s)`, `(eval as any)(s)`, `(eval satisfies F)(s)` and
      // `(<any>eval)(s)` still call `eval` directly: the wrappers are types only.
      let callee: TSESTree.Node = id;
      while (
        callee.parent !== undefined &&
        (callee.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
          callee.parent.type === AST_NODE_TYPES.TSAsExpression ||
          callee.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
          callee.parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
        callee.parent.expression === callee
      ) {
        callee = callee.parent;
      }
      return (
        callee.parent?.type === AST_NODE_TYPES.CallExpression &&
        callee.parent.callee === callee &&
        id.range[0] >= start &&
        id.range[1] <= end
      );
    },
  );
}

/**
 * True for a parameter of a sloppy-mode function that reads `arguments`,
 * where the two alias each other: `arguments[0] = y` changes the parameter.
 */
function argumentsAliased(variable: Variable): boolean {
  const home = variable.scope;
  if (home.isStrict || !variable.defs.some((def) => def.type === 'Parameter')) {
    return false;
  }
  const args = home.set.get('arguments');
  return args !== undefined && args.references.length > 0;
}

/** `Object.<name>` / `Reflect.<name>` functions that change their first argument. */
const OBJECT_WRITERS: Readonly<Record<string, ReadonlySet<string>>> = {
  Object: new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']),
  Reflect: new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf']),
};

/** True for a call such as `Object.assign(x, ...)` whose first argument is `node`. */
function isObjectWriterTarget(node: TSESTree.Node, call: TSESTree.Node | undefined): boolean {
  if (
    call?.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== node ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    call.callee.computed ||
    call.callee.object.type !== AST_NODE_TYPES.Identifier ||
    call.callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  return OBJECT_WRITERS[call.callee.object.name]?.has(call.callee.property.name) === true;
}

/**
 * True when the binding was given an array, object or `new` value somewhere
 * (`const parts = [x]`): a container whose contents a helper can change.
 */
function holdsContainer(variable: Variable): boolean {
  let holds = HOLDS_CONTAINER.get(variable);
  if (holds === undefined) {
    holds = variable.references.some((reference) => {
      const value = reference.writeExpr;
      return (
        value?.type === AST_NODE_TYPES.ArrayExpression ||
        value?.type === AST_NODE_TYPES.ObjectExpression ||
        value?.type === AST_NODE_TYPES.NewExpression
      );
    });
    HOLDS_CONTAINER.set(variable, holds);
  }
  return holds;
}

/** Asked for every reference of a binding at every guard, so a scan each time would be cubic in the guards. */
const HOLDS_CONTAINER = new WeakMap<Variable, boolean>();

/** The properties of a URL object that are strings: a name bound to one cannot change the URL. */
const URL_STRING_FIELDS: ReadonlySet<string> = new Set([
  'href',
  'origin',
  'protocol',
  'username',
  'password',
  'host',
  'hostname',
  'port',
  'pathname',
  'search',
  'hash',
]);

/**
 * True when the reference is the source of `const { pathname, search: q } = u`
 * for a binding only ever given `new URL(...)` (the global), and the pattern
 * binds plain names to string fields of a URL and nothing else (no default,
 * rest element, nested pattern, computed key, or object field such as
 * `searchParams`). The names hold strings, so nothing reaches the URL object
 * through them.
 */
function readsUrlStrings(reference: Reference): boolean {
  const declarator = reference.identifier.parent;
  const variable = reference.resolved;
  if (
    variable === null ||
    declarator?.type !== AST_NODE_TYPES.VariableDeclarator ||
    declarator.init !== reference.identifier ||
    declarator.id.type !== AST_NODE_TYPES.ObjectPattern ||
    declarator.parent.kind !== 'const'
  ) {
    return false;
  }
  const strings = declarator.id.properties.every(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      URL_STRING_FIELDS.has(property.key.name) &&
      property.value.type === AST_NODE_TYPES.Identifier,
  );
  const writes = variable.references.filter((candidate) => candidate.isWrite());
  return (
    strings &&
    writes.length > 0 &&
    writes.every((write) => {
      const value = write.writeExpr == null ? null : unwrap(write.writeExpr);
      if (value?.type !== AST_NODE_TYPES.NewExpression || value.callee.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const callee = findVariable(write.from, value.callee);
      return (
        value.callee.name === 'URL' &&
        (callee === null || callee.defs.length === 0) &&
        !withMayShadow(value.callee, callee)
      );
    })
  );
}

/**
 * The references that change what the binding holds without assigning it,
 * reached from `reference`: `x.push(y)`, `x[0] = y`, `x.length = 0`, `x.n++`,
 * `Object.assign(x, y)`, or the same through an alias (`const p = x;
 * p.push(y)` yields the `p` of `p.push`). For a binding known to hold a
 * container, handing it to a function (`mutate(x)`), storing it in an array,
 * an object or a member, destructuring it, or yielding it also counts: the
 * other side can change it (a URL object destructured into its string fields
 * is the exception, see {@link readsUrlStrings}). A binding given a request
 * field (`const x = req.query.next`) is not known to hold one, so only what is
 * written on it here counts; `heldUnchanged` asks about the rest. Empty when the reference changes nothing, null
 * when it cannot be told. A checked array changed after the check no longer
 * holds the checked text.
 */
function contentChanges(reference: Reference, depth = 0): Reference[] | null {
  if (depth > MAX_DEPTH) {
    return null;
  }
  const identifier = reference.identifier;
  const parent = identifier.parent;
  if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === identifier) {
    const use = parent.parent;
    const changes =
      (use.type === AST_NODE_TYPES.AssignmentExpression && use.left === parent) ||
      (use.type === AST_NODE_TYPES.UpdateExpression && use.argument === parent) ||
      (use.type === AST_NODE_TYPES.UnaryExpression &&
        use.operator === 'delete' &&
        use.argument === parent) ||
      (use.type === AST_NODE_TYPES.CallExpression &&
        use.callee === parent &&
        !parent.computed &&
        parent.property.type === AST_NODE_TYPES.Identifier &&
        MUTATING_METHODS.has(parent.property.name));
    return changes ? [reference] : [];
  }
  if (isObjectWriterTarget(identifier, parent)) {
    return [reference];
  }
  if (readsUrlStrings(reference)) {
    return [];
  }
  const container = reference.resolved !== null && holdsContainer(reference.resolved);
  // `const p = x` or `p = x`: what `p` does to the value, `x` does too.
  const aliasId =
    parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.init === identifier
      ? parent.id
      : parent?.type === AST_NODE_TYPES.AssignmentExpression &&
          parent.operator === '=' &&
          parent.right === identifier
        ? parent.left
        : null;
  if (aliasId !== null && aliasId.type === AST_NODE_TYPES.Identifier) {
    const alias = findVariable(reference.from, aliasId);
    if (alias === null) {
      return null;
    }
    const out: Reference[] = [];
    for (const aliasReference of alias.references) {
      const changes = contentChanges(aliasReference, depth + 1);
      if (changes === null) {
        return null;
      }
      out.push(...changes);
    }
    return out;
  }
  const escapes =
    aliasId !== null ||
    (parent?.type === AST_NODE_TYPES.CallExpression && parent.callee !== identifier) ||
    (parent?.type === AST_NODE_TYPES.NewExpression && parent.callee !== identifier) ||
    parent?.type === AST_NODE_TYPES.ArrayExpression ||
    (parent?.type === AST_NODE_TYPES.Property && parent.value === identifier) ||
    parent?.type === AST_NODE_TYPES.YieldExpression;
  return container && escapes ? [reference] : [];
}

/** The initializer of a `const` declared once with a plain identifier, else null. */
function constInit(variable: Variable): TSESTree.Expression | null {
  const def = variable.defs[0];
  if (
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init === null
  ) {
    return null;
  }
  return def.node.init;
}

/** Resolves an identifier to its in-file `const` initializer, repeatedly. */
function resolveConst(node: TSESTree.Node, sourceCode: SourceCode): TSESTree.Node {
  let current = unwrap(node);
  for (let depth = 0; depth < MAX_DEPTH && current.type === AST_NODE_TYPES.Identifier; depth += 1) {
    const variable = variableOf(current, sourceCode);
    const init = variable === null ? null : constInit(variable);
    if (init === null) {
      return current;
    }
    current = unwrap(init);
  }
  return current;
}

/**
 * The identifiers {@link resolveConst} walks through from `node`, in order
 * (`B` then `A` for `const A = [...]; const B = A`). Each one is a name the
 * same array or `Set` can be changed through.
 */
function constChain(node: TSESTree.Node, sourceCode: SourceCode): TSESTree.Identifier[] {
  const chain: TSESTree.Identifier[] = [];
  let current = unwrap(node);
  for (let depth = 0; depth < MAX_DEPTH && current.type === AST_NODE_TYPES.Identifier; depth += 1) {
    chain.push(current);
    const variable = variableOf(current, sourceCode);
    const init = variable === null ? null : constInit(variable);
    if (init === null) {
      break;
    }
    current = unwrap(init);
  }
  return chain;
}

function isStaticLiteral(node: TSESTree.Node, sourceCode?: SourceCode): boolean {
  const inner = unwrap(node, sourceCode);
  if (inner.type === AST_NODE_TYPES.Literal) {
    return typeof inner.value === 'string' || typeof inner.value === 'number';
  }
  return inner.type === AST_NODE_TYPES.TemplateLiteral && inner.expressions.length === 0;
}

/** True when `node` is the receiver of a `.<method>(...)` call. */
function isMethodReceiver(node: TSESTree.Node, methods: ReadonlySet<string>): boolean {
  const member = node.parent;
  return (
    member?.type === AST_NODE_TYPES.MemberExpression &&
    member.object === node &&
    !member.computed &&
    member.property.type === AST_NODE_TYPES.Identifier &&
    methods.has(member.property.name) &&
    member.parent.type === AST_NODE_TYPES.CallExpression &&
    member.parent.callee === member
  );
}

const LIST_READS: ReadonlySet<string> = new Set(['includes', 'indexOf']);
const SET_READS: ReadonlySet<string> = new Set(['has']);

/**
 * True when an identifier names a `const` whose contents never change: it is
 * not exported, and every use of it is a read the caller allows (a `.includes`
 * / `.has` receiver, or the argument of `new Set(list)`). `const` fixes the
 * binding, not the array or `Set` it holds.
 */
function isUnchangedConst(
  node: TSESTree.Node,
  reads: ReadonlySet<string>,
  sourceCode: SourceCode,
): boolean {
  const inner = unwrap(node);
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    // An inline literal cannot be reached by anything else.
    return true;
  }
  const variable = variableOf(inner, sourceCode);
  const def = variable?.defs[0];
  if (variable === null || def?.type !== 'Variable' || isReachableElsewhere(variable)) {
    return false;
  }
  return variable.references.every((reference) => {
    if (reference.init === true) {
      return true;
    }
    const identifier = reference.identifier;
    if (!reference.isRead() || reference.isWrite()) {
      return false;
    }
    if (isMethodReceiver(identifier, reads)) {
      return true;
    }
    const parent = identifier.parent;
    return (
      reads === LIST_READS &&
      parent?.type === AST_NODE_TYPES.NewExpression &&
      isGlobal(parent.callee, 'Set', sourceCode) &&
      parent.arguments.length === 1 &&
      parent.arguments[0] === identifier
    );
  });
}

/**
 * True when every `const` on the way from `node` to the literal is unchanged
 * ({@link isUnchangedConst}): with `const B = A`, a `A.push(x)` changes the
 * list `B.includes` reads. An alias is itself a use of `A` that is not a read,
 * so a list reached through one is refused, as a regex is.
 */
function isUnchangedChain(
  node: TSESTree.Node,
  reads: ReadonlySet<string>,
  sourceCode: SourceCode,
): boolean {
  const chain = constChain(node, sourceCode);
  return chain.length === 0
    ? isUnchangedConst(node, reads, sourceCode)
    : chain.every((identifier) => isUnchangedConst(identifier, reads, sourceCode));
}

/** True for an array literal (possibly behind a `const` that never changes) of string or number literals only. */
function isLiteralList(
  node: TSESTree.Node,
  sourceCode: SourceCode,
  observe?: LiteralObserver,
): boolean {
  const resolved = resolveConst(node, sourceCode);
  const frozen = frozenArgument(resolved, sourceCode);
  // `Object.freeze([...])`: the contents cannot change, whatever else reads the list.
  const list = frozen ?? resolved;
  const literal =
    list.type === AST_NODE_TYPES.ArrayExpression &&
    list.elements.length > 0 &&
    list.elements.every((element) => element !== null && isStaticLiteral(element)) &&
    (frozen !== null || isUnchangedChain(node, LIST_READS, sourceCode));
  if (literal && observe !== undefined) {
    for (const element of list.elements) {
      observe(literalText(element as TSESTree.Node));
    }
  }
  return literal;
}

/** Told the text of each literal a proof rests on (see `ProvenSafeOptions.onLiteral`). */
type LiteralObserver = (value: string) => void;

/** The text of a literal {@link isStaticLiteral} accepts. */
function literalText(node: TSESTree.Node): string {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.TemplateLiteral) {
    return inner.quasis[0]?.value.cooked ?? '';
  }
  return inner.type === AST_NODE_TYPES.Literal ? String(inner.value) : '';
}

/** For `Object.freeze(x)` with the global `Object`, the `x`; else null. */
function frozenArgument(node: TSESTree.Node, sourceCode: SourceCode): TSESTree.Node | null {
  const inner = unwrap(node);
  return inner.type === AST_NODE_TYPES.CallExpression &&
    inner.callee.type === AST_NODE_TYPES.MemberExpression &&
    !inner.callee.computed &&
    isGlobal(inner.callee.object, 'Object', sourceCode) &&
    inner.callee.property.type === AST_NODE_TYPES.Identifier &&
    inner.callee.property.name === 'freeze' &&
    inner.arguments.length === 1 &&
    inner.arguments[0]?.type !== AST_NODE_TYPES.SpreadElement
    ? unwrap(inner.arguments[0] as TSESTree.Node)
    : null;
}

/** True for `new Set([...literals])`, inline or behind a `const` that never changes. */
function isLiteralSet(
  node: TSESTree.Node,
  sourceCode: SourceCode,
  observe?: LiteralObserver,
): boolean {
  const resolved = resolveConst(node, sourceCode);
  return (
    isUnchangedChain(node, SET_READS, sourceCode) &&
    resolved.type === AST_NODE_TYPES.NewExpression &&
    isGlobal(resolved.callee, 'Set', sourceCode) &&
    resolved.arguments.length === 1 &&
    resolved.arguments[0] !== undefined &&
    resolved.arguments[0].type !== AST_NODE_TYPES.SpreadElement &&
    isLiteralList(resolved.arguments[0], sourceCode, observe)
  );
}

const REGEX_READS: ReadonlySet<string> = new Set(['test', 'exec']);
/** Calls that only read a regex passed to them. */
const REGEX_TAKING_METHODS: ReadonlySet<string> = new Set([
  'pattern',
  'regex',
  'match',
  'matchAll',
  'search',
  'replace',
  'replaceAll',
  'split',
]);

/**
 * True when a `const` regex binding never changes: not exported, and every use
 * is a `.test` / `.exec` call on it or an argument of a call that only reads
 * it (`.pattern(re)`, `s.match(re)`). `re.test = ...` or `re.compile(...)`
 * would change what the check does.
 */
function isUnchangedRegex(node: TSESTree.Identifier, sourceCode: SourceCode): boolean {
  const variable = variableOf(node, sourceCode);
  const def = variable?.defs[0];
  if (variable === null || def?.type !== 'Variable' || isReachableElsewhere(variable)) {
    return false;
  }
  return variable.references.every((reference) => {
    if (reference.init === true) {
      return true;
    }
    const identifier = reference.identifier;
    if (!reference.isRead() || reference.isWrite()) {
      return false;
    }
    if (isMethodReceiver(identifier, REGEX_READS)) {
      return true;
    }
    const call = identifier.parent;
    return (
      call?.type === AST_NODE_TYPES.CallExpression &&
      call.arguments.includes(identifier as TSESTree.Expression) &&
      call.callee.type === AST_NODE_TYPES.MemberExpression &&
      !call.callee.computed &&
      call.callee.property.type === AST_NODE_TYPES.Identifier &&
      REGEX_TAKING_METHODS.has(call.callee.property.name)
    );
  });
}

/** The regex literal an expression is, inline or behind a `const` that never changes. */
function regexOf(
  node: TSESTree.Node,
  sourceCode: SourceCode,
): { pattern: string; flags: string } | null {
  let current = unwrap(node);
  for (let depth = 0; depth < MAX_DEPTH && current.type === AST_NODE_TYPES.Identifier; depth += 1) {
    const variable = variableOf(current, sourceCode);
    const init = variable === null ? null : constInit(variable);
    if (init === null || !isUnchangedRegex(current, sourceCode)) {
      return null;
    }
    current = unwrap(init);
  }
  if (current.type === AST_NODE_TYPES.Literal && 'regex' in current) {
    return current.regex;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Checks and guards
// ---------------------------------------------------------------------------

/**
 * Decides whether a regex check proves a value. `literal`, when set, is told
 * the text of each literal a check rests on (see `ProvenSafeOptions.onLiteral`).
 */
interface RegexJudge {
  (pattern: string, flags: string): boolean;
  readonly literal?: LiteralObserver;
  /** Accept only comparisons that prove the value is a string, not `==`, which `['a'] == 'a'` passes. */
  readonly strict?: boolean;
}

/** What a check must be about: a binding, or any expression a predicate accepts. */
type Subject = Variable | ((node: TSESTree.Node) => boolean);

function readsVariable(node: TSESTree.Node, subject: Subject, sourceCode: SourceCode): boolean {
  if (typeof subject === 'function') {
    return subject(unwrap(node));
  }
  return subjectVariable(node, sourceCode) === subject || carriesSubject(node, subject, sourceCode);
}

/**
 * True when `node` holds the very value of the subject binding through exact
 * moves (`const relay = x`, `forward(x)`, `{ value: x }.value`, `[x][0]`, the
 * one element a callback receives; see `./value-flow`), so a check on `node`
 * is a check on the subject. Every binding on the way, the subject included,
 * must be one that never holds another value: a move that lands on a binding
 * written after its declaration says where the value was taken, not what the
 * subject holds at the sink, and is refused. So is a `var` subject, which a
 * move written above its initializer reads as `undefined`.
 */
function carriesSubject(node: TSESTree.Node, subject: Variable, sourceCode: SourceCode): boolean {
  const def = subject.defs[0];
  if (subject.defs.length !== 1 || (def?.type === 'Variable' && def.parent.kind === 'var')) {
    return false;
  }
  const start = peelStringWrappers(node, sourceCode);
  for (const step of flowSteps(start, start, sourceCode).slice(1)) {
    if (step.sink !== start) {
      return false;
    }
    const inner = step.node;
    if (inner.type === AST_NODE_TYPES.Identifier && variableOf(inner, sourceCode) === subject) {
      return true;
    }
  }
  return false;
}

function memberCall(node: TSESTree.Node, method: string): TSESTree.CallExpression | null {
  const inner = unwrap(node);
  return inner.type === AST_NODE_TYPES.CallExpression &&
    inner.callee.type === AST_NODE_TYPES.MemberExpression &&
    !inner.callee.computed &&
    inner.callee.property.type === AST_NODE_TYPES.Identifier &&
    inner.callee.property.name === method &&
    inner.arguments.length === 1 &&
    inner.arguments[0]?.type !== AST_NODE_TYPES.SpreadElement
    ? inner
    : null;
}

/**
 * `x === 'lit'` or `'lit' === x` (`!==` when `negated`). Loose `==` / `!=`
 * counts only against a string literal: `' 1\n' == 1` is true. It does not
 * count with `strict`: `['a'] == 'a'` is true as well.
 */
function isLiteralComparison(
  node: TSESTree.Node,
  variable: Subject,
  negated: boolean,
  sourceCode: SourceCode,
  { literal: observe, strict: onlyStrict = false }: Pick<RegexJudge, 'literal' | 'strict'> = {},
): boolean {
  const inner = unwrap(node);
  if (inner.type !== AST_NODE_TYPES.BinaryExpression) {
    return false;
  }
  const strict = negated ? '!==' : '===';
  const loose = negated ? '!=' : '==';
  if (inner.operator !== strict && (onlyStrict || inner.operator !== loose)) {
    return false;
  }
  const literalOk = (raw: TSESTree.Node): boolean => {
    // An in-file `const` string or number is as fixed as the literal itself.
    const side = resolveConst(raw, sourceCode);
    if (!isStaticLiteral(side)) {
      return false;
    }
    const value = unwrap(side);
    const ok =
      inner.operator === strict ||
      value.type === AST_NODE_TYPES.TemplateLiteral ||
      (value.type === AST_NODE_TYPES.Literal && typeof value.value === 'string');
    if (ok) {
      observe?.(literalText(side));
    }
    return ok;
  };
  return (
    (readsVariable(inner.left, variable, sourceCode) && literalOk(inner.right)) ||
    (readsVariable(inner.right, variable, sourceCode) && literalOk(inner.left))
  );
}

/** A positive check on `variable`: true only when the value passed it. */
function isCheck(
  node: TSESTree.Node,
  variable: Subject,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  const inner = unwrap(node);
  const includes = memberCall(inner, 'includes');
  if (
    includes !== null &&
    includes.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(includes.arguments[0] as TSESTree.Node, variable, sourceCode) &&
    isLiteralList(includes.callee.object, sourceCode, judge.literal)
  ) {
    return true;
  }
  const has = memberCall(inner, 'has');
  if (
    has !== null &&
    has.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(has.arguments[0] as TSESTree.Node, variable, sourceCode) &&
    isLiteralSet(has.callee.object, sourceCode, judge.literal)
  ) {
    return true;
  }
  const test = memberCall(inner, 'test');
  if (
    test !== null &&
    test.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(test.arguments[0] as TSESTree.Node, variable, sourceCode)
  ) {
    const regex = regexOf(test.callee.object, sourceCode);
    return regex !== null && judge(regex.pattern, regex.flags);
  }
  return (
    indexOfCheck(inner, variable, true, sourceCode, judge.literal) ||
    isLiteralComparison(inner, variable, false, sourceCode, judge)
  );
}

/**
 * `LIST.indexOf(x)` compared so the test holds only when `x` is in the list
 * (`positive`: `!== -1`, `>= 0`, `> -1`) or only when it is not (`=== -1`,
 * `< 0`), with the list one {@link isLiteralList} accepts.
 */
function indexOfCheck(
  node: TSESTree.Node,
  subject: Subject,
  positive: boolean,
  sourceCode: SourceCode,
  observe?: LiteralObserver,
): boolean {
  const inner = unwrap(node);
  if (inner.type !== AST_NODE_TYPES.BinaryExpression) {
    return false;
  }
  const call = memberCall(inner.left, 'indexOf');
  const bound = unwrap(inner.right);
  if (
    call === null ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    !readsVariable(call.arguments[0] as TSESTree.Node, subject, sourceCode) ||
    !isLiteralList(call.callee.object, sourceCode, observe)
  ) {
    return false;
  }
  const value =
    bound.type === AST_NODE_TYPES.Literal && typeof bound.value === 'number'
      ? bound.value
      : bound.type === AST_NODE_TYPES.UnaryExpression &&
          bound.operator === '-' &&
          bound.argument.type === AST_NODE_TYPES.Literal &&
          bound.argument.value === 1
        ? -1
        : null;
  if (value === null) {
    return false;
  }
  const op = inner.operator;
  if (positive) {
    return (
      ((op === '!==' || op === '!=') && value === -1) ||
      (op === '>=' && value === 0) ||
      (op === '>' && value === -1)
    );
  }
  return ((op === '===' || op === '==') && value === -1) || (op === '<' && value === 0);
}

function flattenLogical(node: TSESTree.Node, operator: '&&' | '||'): TSESTree.Node[] {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.LogicalExpression && inner.operator === operator) {
    return [...flattenLogical(inner.left, operator), ...flattenLogical(inner.right, operator)];
  }
  return [inner];
}

/** A test that is true whenever the check failed: `!check`, `a !== 'x' && a !== 'y'`, `!check || other`. */
function failsUnlessChecked(
  node: TSESTree.Node,
  variable: Subject,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  return flattenLogical(node, '||').some((term) => {
    if (term.type === AST_NODE_TYPES.UnaryExpression && term.operator === '!') {
      return isCheck(term.argument, variable, judge, sourceCode);
    }
    if (indexOfCheck(term, variable, false, sourceCode, judge.literal)) {
      return true;
    }
    const conjuncts = flattenLogical(term, '&&');
    return conjuncts.every((conjunct) =>
      isLiteralComparison(conjunct, variable, true, sourceCode, judge),
    );
  });
}

/** A test that is true only when the check passed: `check`, `a === 'x' || a === 'y'`, `check && other`. */
function holdsOnlyIfChecked(
  node: TSESTree.Node,
  variable: Subject,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  return flattenLogical(node, '&&').some((term) => {
    const disjuncts = flattenLogical(term, '||');
    return disjuncts.length === 1
      ? isCheck(term, variable, judge, sourceCode)
      : disjuncts.every((disjunct) =>
          isLiteralComparison(disjunct, variable, false, sourceCode, judge),
        );
  });
}

function exitsBlock(node: TSESTree.Statement): boolean {
  switch (node.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
    case AST_NODE_TYPES.BreakStatement:
    case AST_NODE_TYPES.ContinueStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement: {
      const last = node.body.at(-1);
      return last !== undefined && exitsBlock(last);
    }
    default:
      return false;
  }
}

type GuardTest = (test: TSESTree.Expression, negated: boolean) => boolean;

/** The nearest function around `node`, or null at the top level. */
function enclosingFunction(node: TSESTree.Node): TSESTree.Node | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      return current;
    }
  }
  return null;
}

/**
 * True when `name` is the one parameter of `fn`, a callback run where it is
 * passed (see `isImmediateCallback`) that is neither async nor a generator,
 * and `value` is what it receives, written in the function around the call
 * (`ok` in `[ok].forEach((relay) => ...)` or `Promise.resolve(ok).then((relay)
 * => ...)`). That move is the only one a test may take out of the function it
 * is read in: the callback runs at once, before anything after the call, and
 * nothing else reaches the value it was handed.
 */
function handsInParameter(
  name: TSESTree.Expression,
  value: TSESTree.Node,
  fn: TSESTree.Node | null,
  sourceCode: SourceCode,
): boolean {
  if (
    fn === null ||
    (fn.type !== AST_NODE_TYPES.ArrowFunctionExpression && fn.type !== AST_NODE_TYPES.FunctionExpression) ||
    fn.async ||
    fn.generator ||
    fn.params.length !== 1 ||
    name.type !== AST_NODE_TYPES.Identifier ||
    !isImmediateCallback(fn, sourceCode)
  ) {
    return false;
  }
  const variable = variableOf(name, sourceCode);
  const def = variable?.defs[0];
  return (
    variable !== null &&
    variable.defs.length === 1 &&
    def?.type === 'Parameter' &&
    def.node === fn &&
    fn.params[0] === def.name &&
    enclosingFunction(value) === enclosingFunction(fn)
  );
}

/**
 * A guard test read through `!`, through a `const` boolean declared in the
 * same function (`const ok = A && B; if (!ok) return`) and through exact
 * moves (`./value-flow`) written earlier in that function or inside the test
 * itself (`forward(ok)`): the test it stands for, whether it is negated, and
 * where the check really ran. A test inside a callback run where it is passed
 * is read back into the function around it only through the one parameter
 * that callback is handed (`[ok].forEach((v) => { if (!v) return; ... })`, see
 * `handsInParameter`), never through a `const` or a holder it reads directly.
 * Null when the test is already plain.
 */
function expandTest(
  test: TSESTree.Expression,
  negated: boolean,
  at: TSESTree.Node,
  sourceCode: SourceCode,
): { test: TSESTree.Expression; negated: boolean; position: number } | null {
  let current = unwrap(test) as TSESTree.Expression;
  let flipped = negated;
  let position = at.range[0];
  let changed = false;
  // The function `current` is read in: a `const` or a move counts only when
  // written there, except the one parameter handed in (`handsInParameter`).
  let readIn = enclosingFunction(at);
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (current.type === AST_NODE_TYPES.UnaryExpression && current.operator === '!') {
      current = unwrap(current.argument) as TSESTree.Expression;
      flipped = !flipped;
      changed = true;
      continue;
    }
    const variable = current.type === AST_NODE_TYPES.Identifier ? variableOf(current, sourceCode) : null;
    const init = variable === null ? null : constInit(variable);
    if (init === null) {
      // The boolean it holds exactly, written earlier in the same function
      // (`const holder = { value: ok }; if (!holder.value) return`).
      const step = flowStep(current, at, sourceCode);
      // A value written inside the test itself (`forward(ok)` hands `ok` on) is read as the test runs.
      const inTest =
        step !== null && step.node.range[0] >= test.range[0] && step.node.range[1] <= test.range[1];
      if (
        step === null ||
        (!inTest && step.node.range[0] > at.range[0]) ||
        (enclosingFunction(step.node) !== readIn && !handsInParameter(current, step.node, readIn, sourceCode))
      ) {
        break;
      }
      readIn = enclosingFunction(step.node);
      current = unwrap(step.node) as TSESTree.Expression;
      position = Math.min(position, step.node.range[0]);
      changed = true;
      continue;
    }
    if (
      variable === null ||
      isImportBinding(variable) ||
      enclosingFunction(init) !== readIn ||
      init.range[0] > at.range[0]
    ) {
      break;
    }
    current = unwrap(init) as TSESTree.Expression;
    position = Math.min(position, init.range[0]);
    changed = true;
  }
  return changed ? { test: current, negated: flipped, position } : null;
}

/**
 * True when a guard runs before `sink` on every path to it: an `if` that
 * exits, before the sink in an enclosing block, whose test is true when the
 * value failed (`negated`); an `if` around the sink whose test passed; or a
 * `test ? sink : other` (or `test ? other : sink`) around it. Only blocks of
 * the function that holds the sink are searched. With `sourceCode`, a test is
 * also read through `!` and a `const` boolean (`const ok = re.test(x)`).
 * `writesEndBefore(position, scope)` says whether the checked bindings are no
 * longer written after a guard at `position`, for a guard and sink that run
 * in the function scope `scope`.
 */
function guardedBefore(
  sink: TSESTree.Node,
  isGuard: GuardTest,
  writesEndBefore: (position: number, scope: Scope | null) => boolean,
  sourceCode?: SourceCode,
): boolean {
  // The function scope the guard and the sink share (see `writtenOnlyBefore`).
  const scope = sourceCode === undefined ? null : sourceCode.getScope(sink).variableScope;
  const passes = (test: TSESTree.Expression, negated: boolean, at: TSESTree.Node): boolean => {
    if (writesEndBefore(at.range[0], scope) && isGuard(test, negated)) {
      return true;
    }
    const expanded = sourceCode === undefined ? null : expandTest(test, negated, at, sourceCode);
    return (
      expanded !== null &&
      writesEndBefore(expanded.position, scope) &&
      isGuard(expanded.test, expanded.negated)
    );
  };
  let child: TSESTree.Node = sink;
  for (let parent = sink.parent; parent != null; child = parent, parent = parent.parent) {
    if (
      parent.type === AST_NODE_TYPES.FunctionDeclaration ||
      parent.type === AST_NODE_TYPES.FunctionExpression ||
      parent.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      // A function can run before the checks that surround its definition
      // (a hoisted declaration, a callback stored and called later), unless it
      // runs right where it is passed (`[x].forEach((v) => ...)`).
      if (sourceCode === undefined || !isImmediateCallback(parent, sourceCode)) {
        return false;
      }
    }
    if (
      parent.type === AST_NODE_TYPES.BlockStatement ||
      parent.type === AST_NODE_TYPES.Program ||
      parent.type === AST_NODE_TYPES.StaticBlock ||
      parent.type === AST_NODE_TYPES.SwitchCase
    ) {
      const body: readonly TSESTree.Node[] =
        parent.type === AST_NODE_TYPES.SwitchCase ? parent.consequent : parent.body;
      const index = body.indexOf(child);
      for (let i = 0; i < index; i += 1) {
        const statement = body[i];
        if (
          statement?.type === AST_NODE_TYPES.IfStatement &&
          statement.alternate === null &&
          exitsBlock(statement.consequent) &&
          passes(statement.test, true, statement)
        ) {
          return true;
        }
      }
    }
    if (
      parent.type === AST_NODE_TYPES.IfStatement ||
      parent.type === AST_NODE_TYPES.ConditionalExpression
    ) {
      if (child === parent.consequent && passes(parent.test, false, parent)) {
        return true;
      }
      if (child === parent.alternate && passes(parent.test, true, parent)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True for an imported binding. An `import { cur }` is a live view of a
 * binding the other module can reassign at any time, so a check on it says
 * nothing about the value read later.
 */
function isImportBinding(variable: Variable): boolean {
  return variable.defs.some((def) => def.type === 'ImportBinding');
}

/** Methods only a string has: on an array or a parsed object the call throws, so what follows it has a string. */
const STRING_ONLY_METHODS: ReadonlySet<string> = new Set([
  'charAt',
  'charCodeAt',
  'endsWith',
  'localeCompare',
  'match',
  'normalize',
  'padEnd',
  'padStart',
  'repeat',
  'replace',
  'replaceAll',
  'search',
  'split',
  'startsWith',
  'substr',
  'substring',
  'toLowerCase',
  'toUpperCase',
  'trim',
]);

/** Accepts the checks that compare without converting: `===`, and `includes`, `has` or `indexOf` on a list. */
const STRICT_CHECKS: RegexJudge = Object.assign(() => false, { strict: true });

/** `typeof x === 'string'`, or `!==` when `negated`, in either order, also behind a `!`. */
function isStringTypeTest(
  node: TSESTree.Node,
  negated: boolean,
  isSubject: (node: TSESTree.Node) => boolean,
): boolean {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    return isStringTypeTest(inner.argument, !negated, isSubject);
  }
  if (
    inner.type !== AST_NODE_TYPES.BinaryExpression ||
    !(negated ? ['!==', '!='] : ['===', '==']).includes(inner.operator)
  ) {
    return false;
  }
  const isPair = (type: TSESTree.Node, text: TSESTree.Node): boolean =>
    type.type === AST_NODE_TYPES.UnaryExpression &&
    type.operator === 'typeof' &&
    isSubject(unwrap(type.argument)) &&
    text.type === AST_NODE_TYPES.Literal &&
    text.value === 'string';
  return isPair(inner.left, inner.right) || isPair(inner.right, inner.left);
}

/**
 * True for a guard test that only a string passes: `typeof x === 'string'`, a
 * strict comparison with literals, or a call of a string-only method on `x`.
 * The test must name `x` itself: a check on `String(x)` proves nothing about
 * `x`, and neither does a regex, which converts what it is given.
 */
function provesString(
  test: TSESTree.Node,
  negated: boolean,
  variable: Variable,
  sourceCode: SourceCode,
): boolean {
  const isBare = (node: TSESTree.Node): boolean =>
    node.type === AST_NODE_TYPES.Identifier && variableOf(node, sourceCode) === variable;
  if (
    negated
      ? failsUnlessChecked(test, isBare, STRICT_CHECKS, sourceCode)
      : holdsOnlyIfChecked(test, isBare, STRICT_CHECKS, sourceCode)
  ) {
    return true;
  }
  // Every term of the exiting `||` or the enclosing `&&` has run by the time the sink does.
  return flattenLogical(test, negated ? '||' : '&&').some((term) => {
    if (isStringTypeTest(term, negated, isBare)) {
      return true;
    }
    const call =
      term.type === AST_NODE_TYPES.UnaryExpression && term.operator === '!' ? unwrap(term.argument) : term;
    return (
      call.type === AST_NODE_TYPES.CallExpression &&
      call.callee.type === AST_NODE_TYPES.MemberExpression &&
      !call.callee.computed &&
      !call.callee.optional &&
      call.callee.property.type === AST_NODE_TYPES.Identifier &&
      STRING_ONLY_METHODS.has(call.callee.property.name) &&
      isBare(unwrap(call.callee.object))
    );
  });
}

const MAY_BE_PROVEN = new WeakMap<Variable, boolean>();

/**
 * True when some read of `variable` stands where `provesString` looks for one:
 * under `typeof`, in a comparison, as the receiver of a method, or as the
 * argument of a list check. Most bindings have none, and then no guard needs reading.
 */
function mayBeProvenString(variable: Variable): boolean {
  let found = MAY_BE_PROVEN.get(variable);
  if (found === undefined) {
    found = variable.references.some(({ identifier }) => {
      const read = outerObject(identifier);
      const use = read.parent;
      switch (use?.type) {
        case AST_NODE_TYPES.UnaryExpression:
          return use.operator === 'typeof';
        case AST_NODE_TYPES.BinaryExpression:
          return true;
        case AST_NODE_TYPES.MemberExpression:
          return use.object === read;
        case AST_NODE_TYPES.CallExpression:
          return ['includes', 'has', 'indexOf'].some((method) => memberCall(use, method) !== null);
        default:
          return false;
      }
    });
    MAY_BE_PROVEN.set(variable, found);
  }
  return found;
}

const STRING_PROOFS = new WeakMap<Variable, WeakMap<TSESTree.Node, boolean>>();

/** True when a guard before `sink` proves that `variable` holds a string there (see `provesString`). */
function isStringAt(variable: Variable, sink: TSESTree.Node, sourceCode: SourceCode): boolean {
  let known = STRING_PROOFS.get(variable);
  if (known === undefined) {
    known = new WeakMap();
    STRING_PROOFS.set(variable, known);
  }
  const cached = known.get(sink);
  if (cached !== undefined) {
    return cached;
  }
  const isGuard: GuardTest = (test, negated) => provesString(test, negated, variable, sourceCode);
  // Most code has no such guard, which costs less to find out than when each binding was last written.
  const proven =
    mayBeProvenString(variable) &&
    guardedBefore(sink, isGuard, () => true, sourceCode) &&
    guardedBefore(sink, isGuard, (position, scope) => writtenOnlyBefore(variable, position, scope), sourceCode);
  known.set(sink, proven);
  return proven;
}

const TYPE_TESTED = new WeakMap<Variable, boolean>();

/** True when some `typeof` reads a member of `root`. Most requests have none, and then no guard needs reading. */
function hasMemberTypeTest(root: Variable): boolean {
  let found = TYPE_TESTED.get(root);
  if (found === undefined) {
    found = root.references.some(({ identifier }) => {
      let outer = outerObject(identifier);
      while (outer.parent?.type === AST_NODE_TYPES.MemberExpression && outer.parent.object === outer) {
        outer = outerObject(outer.parent);
      }
      return outer.parent?.type === AST_NODE_TYPES.UnaryExpression && outer.parent.operator === 'typeof';
    });
    TYPE_TESTED.set(root, found);
  }
  return found;
}

/** What every member read off one object asks of it. */
interface MemberRoot {
  /** The reads that may lead to a member under this first key, those with a key not known included. */
  readonly readsUnder: (source: Variable, key: string | undefined) => readonly Reference[];
  readonly upstream: ReturnType<typeof upstreamMembers>;
  /** True when every value of the binding is a part of the request, so that `upstream` is complete. */
  readonly isPlain: boolean;
}

const MEMBER_ROOTS = new WeakMap<Variable, MemberRoot>();

/** Kept per binding, so that a handler which proves many fields of one body does not read all its uses for each. */
function memberRoot(root: Variable, sourceCode: SourceCode): MemberRoot {
  const known = MEMBER_ROOTS.get(root);
  if (known !== undefined) {
    return known;
  }
  const givenBy = root.references.flatMap((reference) =>
    reference.isWrite() && reference.writeExpr != null ? [reference.writeExpr] : [],
  );
  const isGiving = ({ identifier }: Reference): boolean =>
    givenBy.some(({ range }) => identifier.range[0] >= range[0] && identifier.range[1] <= range[1]);
  const indexes = new Map<Variable, Map<string | null, Reference[]>>();
  const readsUnder = (source: Variable, key: string | undefined): readonly Reference[] => {
    let index = indexes.get(source);
    if (index === undefined) {
      index = new Map();
      for (const reference of source.references) {
        if (source === root ? reference.isWrite() : isGiving(reference)) {
          continue;
        }
        const read = outerObject(reference.identifier);
        const use = read.parent;
        const first = use?.type === AST_NODE_TYPES.MemberExpression && use.object === read ? stepName(use) : null;
        const group = index.get(first);
        if (group === undefined) {
          index.set(first, [reference]);
        } else {
          group.push(reference);
        }
      }
      indexes.set(source, index);
    }
    return [...(index.get(null) ?? []), ...(key === undefined ? [] : (index.get(key) ?? []))];
  };
  const found = {
    readsUnder,
    upstream: upstreamMembers(root, sourceCode),
    isPlain: isGivenByRequest(root, sourceCode),
  };
  MEMBER_ROOTS.set(root, found);
  return found;
}

/** Every guard asks about the same changes, so they are held against the read of the member once. */
const MEMBER_REACH = new WeakMap<TSESTree.Node, Reach>();

/**
 * The checks after which something may still write the member at `path` of the
 * object `root` holds, before it is read at `member`. The object may have been
 * taken off the request (`const body = req.body`, `const { body } = req`), so
 * the places it came from are held to the same, apart from the reads that hand
 * it to `root`. A string read from the member is safe from then on, and a call
 * before the check is over by the time of the check. Another name for the
 * object is not: a write through it can come at any time.
 */
function memberReach(
  root: Variable,
  path: readonly string[],
  member: TSESTree.Node,
  sourceCode: SourceCode,
): Reach {
  const known = MEMBER_REACH.get(member);
  if (known !== undefined) {
    return known;
  }
  const { readsUnder, upstream, isPlain } = memberRoot(root, sourceCode);
  let reach = isPlain ? NEVER : ALWAYS;
  for (const { root: source, path: above } of isPlain ? [{ root, path: [] }, ...upstream] : []) {
    const way = [...above, ...path];
    if (!way.every((key): key is string => key !== null)) {
      reach = ALWAYS;
      break;
    }
    for (const reference of readsUnder(source, way[0])) {
      const change = memberChange(reference, way, sourceCode);
      if (change !== null && !leavesMember(change, sourceCode)) {
        reach = eitherReach(reach, reachOf(change.at, mayWriteLater(change, sourceCode), member, sourceCode));
      }
    }
  }
  MEMBER_REACH.set(member, reach);
  return reach;
}

/** True for a use of an object that cannot write the member the path leads to: `JSON.stringify(body)`, `const { other } = body`. */
function leavesMember({ at, rest }: MemberChange, sourceCode: SourceCode): boolean {
  const use = at.parent;
  if (use?.type === AST_NODE_TYPES.VariableDeclarator && use.init === at) {
    return readsOtherKeys(use.id, rest);
  }
  if (use?.type !== AST_NODE_TYPES.CallExpression && use?.type !== AST_NODE_TYPES.NewExpression) {
    return false;
  }
  // `Object.freeze(body)` gives the same object back.
  return use.callee !== at && !isObjectWriterCall(use, sourceCode) && onlyReadsArguments(use, true, sourceCode);
}

/** True when a pattern takes neither the member at `path` apart from its value, nor an object on the way to it. */
function readsOtherKeys(pattern: TSESTree.Node, path: readonly string[]): boolean {
  if (pattern.type !== AST_NODE_TYPES.ObjectPattern) {
    return path.length === 0;
  }
  return pattern.properties.every((property) => {
    if (property.type !== AST_NODE_TYPES.Property) {
      return false;
    }
    const key = propertyKey(property);
    return key !== null && (key !== path[0] || readsOtherKeys(property.value, path.slice(1)));
  });
}

/** A call of a static method of `Object`, which may write its argument or give it back. */
function isObjectWriterCall(
  call: TSESTree.CallExpression | TSESTree.NewExpression,
  sourceCode: SourceCode,
): boolean {
  return (
    call.callee.type === AST_NODE_TYPES.MemberExpression && isGlobal(call.callee.object, 'Object', sourceCode)
  );
}

/** False for a write, and for an object handed to a call of code outside the file, which are over once they ran. */
function mayWriteLater({ at, writes }: MemberChange, sourceCode: SourceCode): boolean {
  const use = at.parent;
  const isCall = use?.type === AST_NODE_TYPES.CallExpression || use?.type === AST_NODE_TYPES.NewExpression;
  if (!isCall) {
    return !writes;
  }
  return isObjectWriterCall(use, sourceCode) || localFunction(use.callee, sourceCode) !== null;
}

const BODY_KEPT = new WeakMap<Variable, Map<string, boolean>>();

/** True when `root` is not assigned after `position` (`let body; try { body = await req.json(); } catch {}`). */
function rootKept(root: Variable, position: number, scope: Scope | null): boolean {
  if (neverReassigned(root)) {
    return true;
  }
  // Every member of one body asks about the same guards.
  const known = BODY_KEPT.get(root) ?? new Map<string, boolean>();
  BODY_KEPT.set(root, known);
  const key = `${String(position)} ${String(scope?.block.range[0])}`;
  const kept = known.get(key) ?? writtenOnlyBefore(root, position, scope);
  known.set(key, kept);
  return kept;
}

const STRING_MEMBERS = new WeakMap<TSESTree.Node, boolean>();

/** True when `typeof` proved the request member read at `member` to be a string there, and nothing can write it in between. */
function isStringMember(member: TSESTree.Node, sourceCode: SourceCode): boolean {
  let proven = STRING_MEMBERS.get(member);
  if (proven === undefined) {
    const root = memberPath(member)?.root;
    const variable = root === undefined ? null : variableOf(root, sourceCode);
    proven =
      variable !== null &&
      hasMemberTypeTest(variable) &&
      memberGuarded(
        member,
        member,
        (isSame) => (test, negated) =>
          flattenLogical(test, negated ? '||' : '&&').some((term) => isStringTypeTest(term, negated, isSame)),
        (path, position, scope) =>
          !passesCheck(memberReach(variable, path, member, sourceCode), position) &&
          rootKept(variable, position, scope),
        sourceCode,
      );
    STRING_MEMBERS.set(member, proven);
  }
  return proven;
}

/** The proofs of a string that end the evidence for a raw request value (see `rawEvidence`). */
function stringProofs(sourceCode: SourceCode): StringProofs {
  return {
    member: (member) => isStringMember(member, sourceCode),
    name: (variable, read) => isStringAt(variable, read, sourceCode),
  };
}

/**
 * True when the text a check at `position` read from `variable` is still what
 * `read` gives the sink: nothing writes the binding later (see
 * `writtenOnlyBefore`), and, for a value that may be a raw request field,
 * nothing changes it in place between the check and its use, through any name
 * or call (see `./raw-values`). A string cannot be changed in place, so a guard
 * that proves one before `sink` settles that question.
 */
function heldUnchanged(
  variable: Variable,
  position: number,
  scope: Scope | null,
  sink: TSESTree.Node,
  read: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  return (
    writtenOnlyBefore(variable, position, scope) &&
    (!rawChangeBefore(read, position, sourceCode, stringProofs(sourceCode)) ||
      isStringAt(variable, sink, sourceCode))
  );
}

/** True when `variable`, read at `read`, holds a value checked against `judge` before `sink`. */
function variableGuarded(
  variable: Variable,
  read: TSESTree.Node,
  sink: TSESTree.Node,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  if (isImportBinding(variable)) {
    return false;
  }
  return guardedBefore(
    sink,
    (test, negated) =>
      negated
        ? failsUnlessChecked(test, variable, judge, sourceCode)
        : holdsOnlyIfChecked(test, variable, judge, sourceCode),
    // The value read at `read` is the checked one only if nothing wrote it
    // after the check or after the read (`const copy = x; x = y; check(x)`).
    (position, scope) =>
      heldUnchanged(variable, Math.min(position, read.range[0]), scope, sink, read, sourceCode),
    sourceCode,
  );
}

// ---------------------------------------------------------------------------
// Schema validation (joi `validate`, zod `parse`)
// ---------------------------------------------------------------------------

const SCHEMA_PATTERN_METHODS: ReadonlySet<string> = new Set(['pattern', 'regex']);
const SCHEMA_LITERAL_METHODS: ReadonlySet<string> = new Set(['valid', 'enum', 'literal']);
/**
 * Methods known only to narrow what a joi or zod schema accepts (or to trim or
 * change case, which only removes or maps characters). Any other method in the
 * chain (`default`, `catch`, `failover`, `pipe`, `transform`, `allow`, `or`,
 * `custom`, ...) can let another value through, so the chain is not read.
 */
const SCHEMA_NARROWING_METHODS: ReadonlySet<string> = new Set([
  // constructors
  'string',
  'number',
  'boolean',
  // presence and labels
  'required',
  'optional',
  'nullable',
  'nonempty',
  'label',
  'description',
  'describe',
  'messages',
  'message',
  'strict',
  'readonly',
  'brand',
  // narrowing checks
  'min',
  'max',
  'length',
  'alphanum',
  'token',
  'hex',
  'guid',
  'uuid',
  'cuid',
  'cuid2',
  'ulid',
  'integer',
  'int',
  'positive',
  'negative',
  'nonnegative',
  'nonpositive',
  'finite',
  'safe',
  'invalid',
  'startsWith',
  'endsWith',
  // value maps that only remove or recase characters
  'trim',
  'lowercase',
  'uppercase',
  'toLowerCase',
  'toUpperCase',
]);

/** Schema methods that map a value to lower case, and to upper case. */
const SCHEMA_LOWERCASE_METHODS: ReadonlySet<string> = new Set(['lowercase', 'toLowerCase']);
const SCHEMA_UPPERCASE_METHODS: ReadonlySet<string> = new Set(['uppercase', 'toUpperCase']);

function isStringLiteral(node: TSESTree.Node | undefined): boolean {
  const inner = node === undefined ? null : unwrap(node);
  return inner?.type === AST_NODE_TYPES.Literal && typeof inner.value === 'string';
}

/**
 * True when a schema chain can only accept values `judge` approves: every
 * method is a constructor, a narrowing check, a `pattern` / `regex` the judge
 * approves (with no options argument, which could be `{ invert: true }`; a
 * string name or message is fine), or `valid` / `enum` / `literal` of literals.
 *
 * The judge is told each literal as written and, when the chain changes case
 * anywhere (`.valid('SUDO').lowercase()`), as each case it can be mapped to:
 * the value can hold the mapped text, whichever side of the check the map runs.
 */
function schemaConfines(node: TSESTree.Node, judge: RegexJudge, sourceCode: SourceCode): boolean {
  let current = unwrap(node);
  let confined = false;
  const literals: string[] = [];
  const collect: LiteralObserver = (text) => literals.push(text);
  let lowered = false;
  let raised = false;
  const confirm = (): true => {
    for (const text of literals) {
      judge.literal?.(text);
      if (lowered) {
        judge.literal?.(text.toLowerCase());
      }
      if (raised) {
        judge.literal?.(text.toUpperCase());
      }
    }
    return true;
  };
  for (let depth = 0; depth < 32; depth += 1) {
    if (current.type === AST_NODE_TYPES.Identifier) {
      const variable = variableOf(current, sourceCode);
      if (isSchemaModule(current, sourceCode)) {
        return confined && variable !== null && isUnchangedSchemaRoot(variable) && confirm();
      }
      // A `const` holding a chain is read on, under the same allowlist, as
      // long as nothing changes it (`S.parse = (v) => v`).
      const init = variable === null ? null : constInit(variable);
      if (init === null || !isUnchangedSchema(variable as Variable, sourceCode)) {
        return false;
      }
      current = unwrap(init);
      continue;
    }
    if (current.type !== AST_NODE_TYPES.CallExpression) {
      return false;
    }
    const callee = current.callee;
    if (
      callee.type !== AST_NODE_TYPES.MemberExpression ||
      callee.computed ||
      callee.property.type !== AST_NODE_TYPES.Identifier
    ) {
      return false;
    }
    const method = callee.property.name;
    const args = current.arguments;
    if (SCHEMA_PATTERN_METHODS.has(method)) {
      const regex = args[0] === undefined ? null : regexOf(args[0], sourceCode);
      if (
        regex === null ||
        !judge(regex.pattern, regex.flags) ||
        args.length > 2 ||
        (args.length === 2 && !isStringLiteral(args[1]))
      ) {
        return false;
      }
      confined = true;
    } else if (SCHEMA_LITERAL_METHODS.has(method)) {
      const literal =
        args.length > 0 &&
        args.every(
          (arg) =>
            arg.type !== AST_NODE_TYPES.SpreadElement &&
            (isStaticLiteral(arg) || isLiteralList(arg, sourceCode)),
        );
      if (!literal) {
        return false;
      }
      for (const arg of args) {
        if (isStaticLiteral(arg)) {
          collect(literalText(arg));
        } else {
          isLiteralList(arg, sourceCode, collect);
        }
      }
      confined = true;
    } else if (!SCHEMA_NARROWING_METHODS.has(method)) {
      return false;
    }
    lowered ||= SCHEMA_LOWERCASE_METHODS.has(method);
    raised ||= SCHEMA_UPPERCASE_METHODS.has(method);
    current = unwrap(callee.object);
  }
  return false;
}

/** True when `node` is a chain that starts at the zod or joi root (`z.object`, `S.extend`). */
function rootsAtSchemaModule(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  let current = unwrap(node);
  for (let depth = 0; depth < 32; depth += 1) {
    if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = unwrap(current.object);
    } else if (current.type === AST_NODE_TYPES.CallExpression) {
      current = unwrap(current.callee);
    } else if (current.type === AST_NODE_TYPES.Identifier) {
      if (isSchemaModule(current, sourceCode)) {
        return true;
      }
      const variable = variableOf(current, sourceCode);
      const init = variable === null ? null : constInit(variable);
      if (init === null) {
        return false;
      }
      current = unwrap(init);
    } else {
      return false;
    }
  }
  return false;
}

/** Methods that run a schema on a value without changing it. */
const SCHEMA_RUN_METHODS: ReadonlySet<string> = new Set([
  'parse',
  'safeParse',
  'parseAsync',
  'safeParseAsync',
  'spa',
  'validate',
  'validateAsync',
  'attempt',
  'assert',
]);

/** Type-only wrappers and `await` around a schema value. */
function outerValue(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (
    current.parent !== undefined &&
    (current.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      current.parent.type === AST_NODE_TYPES.TSAsExpression ||
      current.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    current.parent.expression === current
  ) {
    current = current.parent;
  }
  return current;
}

/**
 * True when the schema value at `node` (a binding's use, or the result of a
 * schema builder call) is only run or built on, so nothing can change what it
 * accepts:
 *   - `node.parse(x)` (or `safeParse`, `validate` and the like), called at once;
 *   - `node.method(...)` whose result is itself used only this way (a chain
 *     step such as `S.min(1)`, which returns a new schema);
 *   - an argument of a schema builder call (`z.object({ m: S })`,
 *     `z.array(S)`), possibly inside an object or array literal, whose result
 *     is itself used only this way;
 *   - the initializer of a binding that follows these rules
 *     ({@link isUnchangedSchema});
 *   - a discarded expression statement.
 * Anything else cancels it: a property read below the schema (`S._def`,
 * `B.shape.m`), a write, a call that hands it to a helper, an export.
 */
function schemaValueIsRead(node: TSESTree.Node, sourceCode: SourceCode, depth: number): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const value = outerValue(node);
  const parent = value.parent;
  if (parent === undefined) {
    return false;
  }
  if (
    parent.type === AST_NODE_TYPES.MemberExpression &&
    parent.object === value &&
    !parent.computed &&
    parent.property.type === AST_NODE_TYPES.Identifier
  ) {
    const call = parent.parent;
    if (call?.type !== AST_NODE_TYPES.CallExpression || call.callee !== parent) {
      return false;
    }
    return (
      SCHEMA_RUN_METHODS.has(parent.property.name) ||
      schemaValueIsRead(call, sourceCode, depth + 1)
    );
  }
  if (parent.type === AST_NODE_TYPES.ExpressionStatement) {
    return true;
  }
  if (
    parent.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === value &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    const holder = variableOf(parent.id, sourceCode);
    return holder !== null && isUnchangedSchema(holder, sourceCode, depth + 1);
  }
  let current: TSESTree.Node = value;
  while (
    (current.parent?.type === AST_NODE_TYPES.Property && current.parent.value === current) ||
    current.parent?.type === AST_NODE_TYPES.ObjectExpression ||
    current.parent?.type === AST_NODE_TYPES.ArrayExpression
  ) {
    current = current.parent;
  }
  const call = current.parent;
  return (
    call?.type === AST_NODE_TYPES.CallExpression &&
    call.arguments.includes(current as TSESTree.CallExpressionArgument) &&
    rootsAtSchemaModule(call.callee, sourceCode) &&
    schemaValueIsRead(call, sourceCode, depth + 1)
  );
}

/** True for a use in a type position (`z.infer<typeof S>`), which never runs. */
function isTypeUse(reference: Reference): boolean {
  const parent = reference.identifier.parent;
  return (
    parent?.type === AST_NODE_TYPES.TSTypeQuery ||
    parent?.type === AST_NODE_TYPES.TSQualifiedName ||
    (reference.isTypeReference && !reference.isValueReference)
  );
}

/**
 * True when nothing changes a schema binding: it is not exported, never
 * reassigned, and every use is a type position or follows
 * {@link schemaValueIsRead}. `S.parse = (v) => v`, `S._def.checks.pop()`,
 * `const d = S._def`, `helper(S)`, or a holder changed through its shape
 * (`const B = z.object({ m: S }); B.shape.m.parse = ...`) all cancel it, as
 * `re.test = ...` cancels a regex.
 */
function isUnchangedSchema(variable: Variable, sourceCode: SourceCode, depth = 0): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  if (
    isReachableElsewhere(variable) ||
    variable.defs.some(
      (def) =>
        def.type === 'Variable' &&
        def.parent.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration,
    )
  ) {
    return false;
  }
  return variable.references.every(
    (reference) =>
      reference.init === true ||
      (!reference.isWrite() &&
        (isTypeUse(reference) ||
          schemaValueIsRead(reference.identifier, sourceCode, depth))),
  );
}

/**
 * True when nothing changes the zod or joi root binding: every use is a type
 * position or a chain of property reads that ends in a call (`z.string()`,
 * `z.coerce.number()`), never a write (`z.ZodString.prototype.parse = ...`),
 * a bare read or an argument (`extendZod(z)`).
 */
function isUnchangedSchemaRoot(variable: Variable): boolean {
  return variable.references.every((reference) => {
    if (reference.init === true || isTypeUse(reference)) {
      return true;
    }
    if (reference.isWrite()) {
      return false;
    }
    let current: TSESTree.Node = outerValue(reference.identifier);
    while (
      current.parent?.type === AST_NODE_TYPES.MemberExpression &&
      current.parent.object === current &&
      !current.parent.computed
    ) {
      current = current.parent;
    }
    return (
      current !== reference.identifier &&
      current.parent?.type === AST_NODE_TYPES.CallExpression &&
      current.parent.callee === current
    );
  });
}

const SCHEMA_MODULES: ReadonlySet<string> = new Set([
  'zod',
  'zod/v3',
  'zod/v4',
  'joi',
  '@hapi/joi',
]);

/** The name a schema module's root is imported under (`import { z } from 'zod'`). */
const SCHEMA_ROOT_EXPORTS: ReadonlySet<string> = new Set(['z', 'default']);

/**
 * True when `node` names the root of a zod or joi import: `import { z } from
 * 'zod'`, `import * as z from 'zod'`, `import Joi from 'joi'`,
 * `const Joi = require('joi')` or `const { z } = require('zod')`. A parameter
 * or any other binding could be an object with `pattern` methods of its own.
 */
function isSchemaModule(node: TSESTree.Identifier, sourceCode: SourceCode): boolean {
  const variable = variableOf(node, sourceCode);
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def === undefined) {
    return false;
  }
  if (def.type === 'ImportBinding') {
    const specifier = def.node;
    return (
      def.parent.type === AST_NODE_TYPES.ImportDeclaration &&
      SCHEMA_MODULES.has(def.parent.source.value) &&
      (specifier.type !== AST_NODE_TYPES.ImportSpecifier ||
        (specifier.imported.type === AST_NODE_TYPES.Identifier
          ? SCHEMA_ROOT_EXPORTS.has(specifier.imported.name)
          : SCHEMA_ROOT_EXPORTS.has(String(specifier.imported.value))))
    );
  }
  if (def.type !== 'Variable' || def.parent.kind !== 'const' || def.node.init === null) {
    return false;
  }
  const init = unwrap(def.node.init);
  const required =
    init.type === AST_NODE_TYPES.CallExpression &&
    isGlobal(init.callee, 'require', sourceCode) &&
    init.arguments.length === 1 &&
    init.arguments[0]?.type === AST_NODE_TYPES.Literal &&
    typeof init.arguments[0].value === 'string' &&
    SCHEMA_MODULES.has(init.arguments[0].value);
  if (!required) {
    return false;
  }
  const id = def.node.id;
  return (
    id.type === AST_NODE_TYPES.Identifier ||
    (id.type === AST_NODE_TYPES.ObjectPattern && destructuresRoot(id, variable.name))
  );
}

/** True when `{ z }` (or `{ z: name }`) binds `name` to the module's `z` export. */
function destructuresRoot(pattern: TSESTree.ObjectPattern, name: string): boolean {
  return pattern.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      SCHEMA_ROOT_EXPORTS.has(property.key.name) &&
      property.value.type === AST_NODE_TYPES.Identifier &&
      property.value.name === name,
  );
}

/** `schema.parse(x)` (throws on failure) whose schema is confined. */
function isConfinedParse(node: TSESTree.Node, judge: RegexJudge, sourceCode: SourceCode): boolean {
  const call = memberCall(node, 'parse');
  return (
    call !== null &&
    call.callee.type === AST_NODE_TYPES.MemberExpression &&
    schemaConfines(call.callee.object, judge, sourceCode)
  );
}

/** `result.success` (or `!result.success` when `negated`) on the given binding. */
function isSuccessTest(
  test: TSESTree.Node,
  result: Variable,
  negated: boolean,
  sourceCode: SourceCode,
): boolean {
  let inner = unwrap(test);
  if (negated) {
    if (inner.type !== AST_NODE_TYPES.UnaryExpression || inner.operator !== '!') {
      return false;
    }
    inner = unwrap(inner.argument);
  }
  return (
    inner.type === AST_NODE_TYPES.MemberExpression &&
    !inner.computed &&
    inner.property.type === AST_NODE_TYPES.Identifier &&
    inner.property.name === 'success' &&
    inner.object.type === AST_NODE_TYPES.Identifier &&
    variableOf(inner.object, sourceCode) === result
  );
}

/**
 * `result.data` where `const result = schema.safeParse(x)` with a confined
 * schema, and `if (!result.success)` exits before the sink (or
 * `if (result.success)` is around it).
 */
function isConfinedSafeParseData(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  if (
    node.type !== AST_NODE_TYPES.MemberExpression ||
    node.computed ||
    node.property.type !== AST_NODE_TYPES.Identifier ||
    node.property.name !== 'data' ||
    node.object.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const result = variableOf(node.object, sourceCode);
  const init = result === null ? null : constInit(result);
  const call = init === null ? null : memberCall(init, 'safeParse');
  if (
    result === null ||
    call === null ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    !schemaConfines(call.callee.object, judge, sourceCode)
  ) {
    return false;
  }
  return guardedBefore(
    sink,
    (test, negated) => isSuccessTest(test, result, negated, sourceCode),
    // Any change to `result` or `result.data`, before or after the check,
    // cancels it: `result.data = other` replaces the checked text.
    (position, scope) => writtenOnlyBefore(result, position, scope) && isUnchangedResultData(result, true),
    sourceCode,
  );
}

/**
 * The schema of `field` in an object schema chain (`z.object({ theme: ... })`,
 * `joi.object({ theme: ... })`), when every method after `object(...)` only
 * narrows; else null.
 */
function objectFieldSchema(
  node: TSESTree.Node,
  field: string,
  sourceCode: SourceCode,
): TSESTree.Node | null {
  // Every `const` on the way must be unchanged (`Body.shape.mode = other`).
  const unchanged = constChain(node, sourceCode).every((identifier) => {
    const variable = variableOf(identifier, sourceCode);
    return variable !== null && isUnchangedSchema(variable, sourceCode);
  });
  if (!unchanged) {
    return null;
  }
  let current = resolveConst(node, sourceCode);
  for (let depth = 0; depth < 16 && current.type === AST_NODE_TYPES.CallExpression; depth += 1) {
    const callee = current.callee;
    if (
      callee.type !== AST_NODE_TYPES.MemberExpression ||
      callee.computed ||
      callee.property.type !== AST_NODE_TYPES.Identifier
    ) {
      return null;
    }
    if (
      callee.property.name === 'object' &&
      callee.object.type === AST_NODE_TYPES.Identifier &&
      isSchemaModule(callee.object, sourceCode)
    ) {
      const root = variableOf(callee.object, sourceCode);
      if (root === null || !isUnchangedSchemaRoot(root)) {
        return null;
      }
      const shape = current.arguments[0] === undefined ? null : unwrap(current.arguments[0]);
      return shape?.type === AST_NODE_TYPES.ObjectExpression ? shapeField(shape, field) : null;
    }
    if (!SCHEMA_NARROWING_METHODS.has(callee.property.name)) {
      return null;
    }
    current = unwrap(callee.object);
  }
  return null;
}

/**
 * The value schema of `field` in an object shape, or null when the field is
 * missing or something after it could replace it: a spread (`...base`), a
 * computed key or a later key of the same name.
 */
function shapeField(shape: TSESTree.ObjectExpression, field: string): TSESTree.Node | null {
  let found: TSESTree.Node | null = null;
  for (const property of shape.properties) {
    if (property.type !== AST_NODE_TYPES.Property || property.computed) {
      if (found !== null) {
        return null;
      }
      continue;
    }
    const key =
      property.key.type === AST_NODE_TYPES.Identifier
        ? property.key.name
        : property.key.type === AST_NODE_TYPES.Literal
          ? String(property.key.value)
          : null;
    if (key === field) {
      if (found !== null) {
        return null;
      }
      found = property.value;
    }
  }
  return found;
}

/**
 * True when `id` (a reference to an object) is the object of a member read
 * that does not change it: not assigned, updated, deleted, destructured into,
 * looped into or called as a method. `parsed.mode = x`, `parsed['mode'] = x`
 * and `delete parsed.mode` are changes.
 */
function isReadOnlyMember(id: TSESTree.Node): boolean {
  const member = id.parent;
  if (member?.type !== AST_NODE_TYPES.MemberExpression || member.object !== id) {
    return false;
  }
  let outer: TSESTree.Node = member;
  while (
    outer.parent !== undefined &&
    (outer.parent.type === AST_NODE_TYPES.ChainExpression ||
      outer.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      outer.parent.type === AST_NODE_TYPES.TSAsExpression ||
      outer.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      outer.parent.type === AST_NODE_TYPES.TSTypeAssertion)
  ) {
    outer = outer.parent;
  }
  const use = outer.parent;
  if (use === undefined) {
    return true;
  }
  switch (use.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return use.left !== outer;
    case AST_NODE_TYPES.UpdateExpression:
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return false;
    case AST_NODE_TYPES.UnaryExpression:
      return use.operator !== 'delete';
    case AST_NODE_TYPES.CallExpression:
      return use.callee !== outer;
    case AST_NODE_TYPES.Property:
      return use.parent.type !== AST_NODE_TYPES.ObjectPattern || use.value !== outer;
    default:
      return true;
  }
}

/**
 * True when nothing changes the object a parse returned: every use of the
 * binding is a read of one of its fields (`parsed.mode`). Any other use
 * (`Object.assign(parsed, x)`, `mutate(parsed)`, an alias) could change a field.
 */
function isUnchangedObject(variable: Variable): boolean {
  return variable.references.every(
    (reference) => reference.init === true || isReadOnlyMember(reference.identifier),
  );
}

/**
 * True when nothing changes the `data` object of a `safeParse` result: every
 * use of the binding reads another property (`result.success`,
 * `result.error`), or reads a field of `result.data` without changing it
 * (`result.data.mode = x` is a change). With `scalar`, `result.data` is a
 * string and may be read on its own; it still must not be written.
 * `Object.assign(result, x)`, `mutate(result)`, an alias and a destructuring
 * target (`({ v: result.data } = x)`) are all changes.
 */
function isUnchangedResultData(result: Variable, scalar = false): boolean {
  return result.references.every((reference) => {
    if (reference.init === true) {
      return true;
    }
    const id = reference.identifier;
    const member = id.parent;
    if (
      member?.type !== AST_NODE_TYPES.MemberExpression ||
      member.object !== id ||
      member.computed ||
      member.property.type !== AST_NODE_TYPES.Identifier ||
      !isReadOnlyMember(id)
    ) {
      return false;
    }
    // `result.error` and `result.success` are other objects; only `data` must stay unchanged.
    return member.property.name !== 'data' || scalar || isReadOnlyMember(member);
  });
}

/** The schema of a `schema.parse(x)` call, a `const` bound to one, else null. */
function parsedSchemaOf(node: TSESTree.Node, sourceCode: SourceCode): TSESTree.Node | null {
  const call = memberCall(resolveConst(node, sourceCode), 'parse');
  return call !== null && call.callee.type === AST_NODE_TYPES.MemberExpression
    ? call.callee.object
    : null;
}

/** `schema.parse(x).theme` or `parsed.theme`, where the object schema confines `theme`. */
function isConfinedParsedField(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  if (
    node.type !== AST_NODE_TYPES.MemberExpression ||
    node.computed ||
    node.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const field = node.property.name;
  const object = unwrap(node.object);
  let schema = parsedSchemaOf(object, sourceCode);
  if (schema !== null && object.type === AST_NODE_TYPES.Identifier) {
    // `const parsed = Body.parse(x); parsed.mode = other` changes the field.
    const parsed = variableOf(object, sourceCode);
    if (parsed === null || !isUnchangedObject(parsed)) {
      return false;
    }
  }
  if (schema === null && isConfinedSafeParseResult(object, sink, sourceCode)) {
    const data = object as TSESTree.MemberExpression;
    const result = variableOf(data.object as TSESTree.Identifier, sourceCode);
    if (result === null || !isUnchangedResultData(result)) {
      return false;
    }
    const call = memberCall(resolveConst(data.object, sourceCode), 'safeParse');
    schema =
      call !== null && call.callee.type === AST_NODE_TYPES.MemberExpression
        ? call.callee.object
        : null;
  }
  const fieldSchema = schema === null ? null : objectFieldSchema(schema, field, sourceCode);
  return fieldSchema !== null && schemaConfines(fieldSchema, judge, sourceCode);
}

/** `result.data` of a `safeParse` result whose failure exits before the sink. */
function isConfinedSafeParseResult(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const inner = unwrap(node);
  if (
    inner.type !== AST_NODE_TYPES.MemberExpression ||
    inner.computed ||
    inner.property.type !== AST_NODE_TYPES.Identifier ||
    inner.property.name !== 'data' ||
    inner.object.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const result = variableOf(inner.object, sourceCode);
  if (result === null || memberCall(resolveConst(inner.object, sourceCode), 'safeParse') === null) {
    return false;
  }
  return guardedBefore(
    sink,
    (test, negated) => isSuccessTest(test, result, negated, sourceCode),
    (position, scope) => writtenOnlyBefore(result, position, scope),
    sourceCode,
  );
}

/** `const { theme } = schema.parse(x)` where the object schema confines `theme`. */
function isConfinedDestructuredField(
  variable: Variable,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  const def = variable.defs[0];
  if (
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    def.node.init === null
  ) {
    return false;
  }
  const schema = parsedSchemaOf(def.node.init, sourceCode);
  if (schema === null) {
    return false;
  }
  for (const property of def.node.id.properties) {
    if (
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      property.value.type === AST_NODE_TYPES.Identifier &&
      property.value.name === variable.name
    ) {
      const fieldSchema = objectFieldSchema(schema, property.key.name, sourceCode);
      return fieldSchema !== null && schemaConfines(fieldSchema, judge, sourceCode);
    }
  }
  return false;
}

/**
 * `const { error, value } = schema.validate(x)` followed by an exiting
 * `if (error)` before the sink, with a confined schema.
 */
function isConfinedValidateValue(
  variable: Variable,
  sink: TSESTree.Node,
  judge: RegexJudge,
  sourceCode: SourceCode,
): boolean {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const') {
    return false;
  }
  const pattern = def.node.id;
  const init = def.node.init;
  if (pattern.type !== AST_NODE_TYPES.ObjectPattern || init === null) {
    return false;
  }
  const call = memberCall(init, 'validate');
  if (
    call === null ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    !schemaConfines(call.callee.object, judge, sourceCode)
  ) {
    return false;
  }
  let valueBinding: string | null = null;
  let errorBinding: TSESTree.Identifier | null = null;
  for (const property of pattern.properties) {
    if (
      property.type !== AST_NODE_TYPES.Property ||
      property.computed ||
      property.key.type !== AST_NODE_TYPES.Identifier
    ) {
      continue;
    }
    if (property.value.type !== AST_NODE_TYPES.Identifier) {
      continue;
    }
    if (property.key.name === 'value') {
      valueBinding = property.value.name;
    } else if (property.key.name === 'error') {
      errorBinding = property.value;
    }
  }
  if (valueBinding !== variable.name || errorBinding === null) {
    return false;
  }
  const errorVariable = variableOf(errorBinding, sourceCode);
  if (errorVariable === null) {
    return false;
  }
  return guardedBefore(
    sink,
    (test, negated) => {
      const inner = unwrap(test);
      return (
        negated &&
        inner.type === AST_NODE_TYPES.Identifier &&
        variableOf(inner, sourceCode) === errorVariable
      );
    },
    () => true,
    sourceCode,
  );
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/** Options for {@link isProvenSafeValue}. */
export interface ProvenSafeOptions {
  /**
   * Also accept values read from `process.env` with a fixed key, which the
   * operator sets, not the requester. Off by default: in CI some variables
   * carry text an outsider chose (`GITHUB_HEAD_REF`, a pull request title).
   */
  readonly trustEnvironment?: boolean;
  /**
   * Told the text of every literal a proof rests on: an allowlist member, a
   * compared literal, a literal schema set, a constant. A caller that reads
   * the value as text (a shell command) learns what it can hold.
   */
  readonly onLiteral?: LiteralObserver;
}

/**
 * True when `node`, used at `sink`, is proven harmless for `context`: a
 * literal or in-file `const` literal, a value guarded before the sink (see the
 * header), a confined schema's output, or (with `trustEnvironment`) a value
 * read from `process.env`. Followed through `const` aliases and `String(x)`.
 */
export function isProvenSafeValue(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  context: GuardContext,
  sourceCode: SourceCode,
  options: ProvenSafeOptions = {},
): boolean {
  const judge: RegexJudge = Object.assign(
    (pattern: string, flags: string) => regexAdmitsOnlySafe(pattern, flags, context),
    { literal: options.onLiteral },
  );
  return provenSafe(node, sink, judge, sourceCode, options, 0);
}

function provenSafe(
  raw: TSESTree.Node,
  sink: TSESTree.Node,
  judge: RegexJudge,
  sourceCode: SourceCode,
  options: ProvenSafeOptions,
  depth: number,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const node = peelStringWrappers(raw, sourceCode);
  if (isStaticLiteral(node, sourceCode)) {
    judge.literal?.(literalText(node));
    return true;
  }
  if (options.trustEnvironment === true && isEnvironmentValue(node, sourceCode, 0)) {
    return true;
  }
  if (
    isConfinedParse(node, judge, sourceCode) ||
    isConfinedSafeParseData(node, sink, judge, sourceCode) ||
    isConfinedParsedField(node, sink, judge, sourceCode)
  ) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = variableOf(node, sourceCode);
    if (variable === null) {
      return false;
    }
    if (
      isConfinedDestructuredField(variable, judge, sourceCode) ||
      variableGuarded(variable, node, sink, judge, sourceCode) ||
      isConfinedValidateValue(variable, sink, judge, sourceCode)
    ) {
      return true;
    }
  }
  // The value it holds exactly: a `const` initializer, a helper's argument,
  // an object property or array element, a callback's value (`./value-flow`).
  const next = flowStep(node, sink, sourceCode);
  return next !== null && provenSafe(next.node, next.sink, judge, sourceCode, options, depth + 1);
}

const ENV_PRESERVING_METHODS: ReadonlySet<string> = new Set([
  'trim',
  'trimStart',
  'trimEnd',
  'toLowerCase',
  'toUpperCase',
  'replace',
  'replaceAll',
  'normalize',
  'toString',
]);

/** `process.env.X` or `process.env['X']`; a computed key (`process.env[name]`) is not read. */
function isProcessEnvRead(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    (!node.computed || isStringLiteral(node.property)) &&
    node.object.type === AST_NODE_TYPES.MemberExpression &&
    !node.object.computed &&
    isGlobal(node.object.object, 'process', sourceCode) &&
    node.object.property.type === AST_NODE_TYPES.Identifier &&
    node.object.property.name === 'env'
  );
}

/**
 * A value read from `process.env`, through `const` bindings, `String()`,
 * string methods with literal arguments, literal fallbacks and templates or
 * concatenations of such values and literals.
 */
function isEnvironmentValue(raw: TSESTree.Node, sourceCode: SourceCode, depth: number): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const node = peelStringWrappers(raw, sourceCode);
  const next = (child: TSESTree.Node): boolean =>
    isStaticLiteral(child) || isEnvironmentValue(child, sourceCode, depth + 1);
  if (isProcessEnvRead(node, sourceCode)) {
    return true;
  }
  switch (node.type) {
    case AST_NODE_TYPES.Identifier: {
      const variable = variableOf(node, sourceCode);
      const init = variable === null ? null : constInit(variable);
      if (init !== null) {
        return next(init);
      }
      // `const { value } = schema.validate(x)` passes `x` through.
      const def = variable?.defs[0];
      if (
        variable?.defs.length === 1 &&
        def?.type === 'Variable' &&
        def.parent.kind === 'const' &&
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        def.node.init !== null
      ) {
        const call = memberCall(def.node.init, 'validate');
        const valueProperty = def.node.id.properties.some(
          (property) =>
            property.type === AST_NODE_TYPES.Property &&
            !property.computed &&
            property.key.type === AST_NODE_TYPES.Identifier &&
            property.key.name === 'value' &&
            property.value.type === AST_NODE_TYPES.Identifier &&
            property.value.name === variable.name,
        );
        return call !== null && valueProperty && next(call.arguments[0] as TSESTree.Node);
      }
      return false;
    }
    case AST_NODE_TYPES.LogicalExpression:
      return next(node.left) && next(node.right);
    case AST_NODE_TYPES.ConditionalExpression:
      return next(node.consequent) && next(node.alternate);
    case AST_NODE_TYPES.TemplateLiteral:
      return node.expressions.every(next);
    case AST_NODE_TYPES.BinaryExpression:
      return node.operator === '+' && next(node.left) && next(node.right);
    case AST_NODE_TYPES.CallExpression: {
      const callee = node.callee;
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        ENV_PRESERVING_METHODS.has(callee.property.name) &&
        node.arguments.every(
          (arg) => arg.type !== AST_NODE_TYPES.SpreadElement && isPlainLiteral(arg),
        ) &&
        next(callee.object)
      );
    }
    default:
      return false;
  }
}

function isPlainLiteral(node: TSESTree.Node): boolean {
  return unwrap(node).type === AST_NODE_TYPES.Literal || isStaticLiteral(node);
}

/** The URL fields whose value names a host and nothing the requester can extend. */
const HOST_FIELDS: ReadonlySet<string> = new Set(['hostname', 'host', 'origin']);

/**
 * Only `origin`: a URL with a scheme that is not http(s) has the origin
 * `null`, while `javascript://app.example.com/%0aalert(1)` still has the
 * hostname `app.example.com`.
 */
const ORIGIN_FIELD: ReadonlySet<string> = new Set(['origin']);

/** Options for {@link isHostPinned}. */
export interface HostPinOptions {
  /**
   * Count a check on `origin` only, not on `hostname` or `host`. For a sink
   * that may hand the URL to script (a client-side router), where a
   * `javascript:` URL with an allowlisted host would run.
   */
  readonly originOnly?: boolean;
}

/** `new URL(x)` with one argument, else null. */
function singleArgumentUrl(node: TSESTree.Node): TSESTree.Node | null {
  const inner = unwrap(node);
  return inner.type === AST_NODE_TYPES.NewExpression &&
    inner.callee.type === AST_NODE_TYPES.Identifier &&
    inner.callee.name === 'URL' &&
    inner.arguments.length === 1 &&
    inner.arguments[0]?.type !== AST_NODE_TYPES.SpreadElement
    ? (inner.arguments[0] as TSESTree.Node)
    : null;
}

/** For `new URL(x).hostname` (or `.host` / `.origin`), the `x`; else null. */
export function hostFieldSubject(
  node: TSESTree.Node,
  fields: ReadonlySet<string> = HOST_FIELDS,
): TSESTree.Node | null {
  const inner = unwrap(node);
  if (
    inner.type !== AST_NODE_TYPES.MemberExpression ||
    inner.computed ||
    inner.property.type !== AST_NODE_TYPES.Identifier ||
    !fields.has(inner.property.name)
  ) {
    return null;
  }
  return singleArgumentUrl(inner.object);
}

/**
 * The bindings that hold `new URL(<variable>).hostname`: every write to such a
 * binding is that read or a literal (`let host = ''`). Returns each with the
 * position of its URL read.
 */
function hostBindingsOf(
  variable: Variable,
  sourceCode: SourceCode,
  fields: ReadonlySet<string>,
): { binding: Variable; readEnd: number }[] {
  const found: { binding: Variable; readEnd: number }[] = [];
  for (const reference of variable.references) {
    if (!reference.isRead()) {
      continue;
    }
    // Climb `String(x)` / `${x}` to the `new URL(...)` argument.
    let node: TSESTree.Node = reference.identifier;
    while (
      node.parent != null &&
      node.parent.type !== AST_NODE_TYPES.NewExpression &&
      peelStringWrappers(node.parent) === peelStringWrappers(node)
    ) {
      node = node.parent;
    }
    const newUrl = node.parent;
    if (newUrl?.type !== AST_NODE_TYPES.NewExpression || singleArgumentUrl(newUrl) !== node) {
      continue;
    }
    const field = newUrl.parent;
    if (field === undefined || hostFieldSubject(field, fields) !== node) {
      continue;
    }
    const holder = field.parent;
    let target: TSESTree.Identifier | null = null;
    if (
      holder?.type === AST_NODE_TYPES.VariableDeclarator &&
      holder.init === field &&
      holder.id.type === AST_NODE_TYPES.Identifier
    ) {
      target = holder.id;
    } else if (
      holder?.type === AST_NODE_TYPES.AssignmentExpression &&
      holder.operator === '=' &&
      holder.right === field &&
      holder.left.type === AST_NODE_TYPES.Identifier
    ) {
      target = holder.left;
    }
    const binding = target === null ? null : variableOf(target, sourceCode);
    if (binding === null) {
      continue;
    }
    const onlyThisOrLiterals = binding.references.every((ref) => {
      if (!ref.isWrite()) {
        return true;
      }
      const written = ref.writeExpr;
      return (
        written === field || (written !== null && written !== undefined && isStaticLiteral(written))
      );
    });
    if (onlyThisOrLiterals) {
      found.push({ binding, readEnd: field.range[1] });
    }
  }
  return found;
}

/**
 * True when the URL `node`, used at `sink`, is host-pinned: its host was read
 * with `new URL(url).hostname` (or `.host` / `.origin`) into a binding that an
 * allowlist check guarded before the sink, and the URL was not written after
 * that read. `new URL(pinned).hostname` itself is pinned too. Followed through
 * `const` aliases and `String(x)`, and through `const { href } = u` for a URL
 * object `u` that passed the check. With `originOnly`, only an `origin` check
 * counts (see {@link HostPinOptions}).
 */
export function isHostPinned(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
  options: HostPinOptions = {},
): boolean {
  const fields = options.originOnly === true ? ORIGIN_FIELD : HOST_FIELDS;
  return hostPinned(node, sink, sourceCode, fields, 0, node.range[0]);
}

/**
 * {@link isHostPinned} for one reading of the value. `readAt` is where the
 * text was read from a URL object on the way (`const h = u.href`, `const {
 * href } = u`): the object must not change after that read either, or the
 * check that follows judges another URL than the one read.
 */
function hostPinned(
  raw: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
  fields: ReadonlySet<string>,
  depth: number,
  readAt: number,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const bare = peelStringWrappers(raw);
  const field = hostFieldSubject(bare, fields);
  const node = peelStringWrappers(field ?? urlObjectOf(raw));
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = variableOf(node, sourceCode);
  if (variable === null || isImportBinding(variable)) {
    return false;
  }
  if (urlObjectPinned(variable, sink, sourceCode, fields, readAt)) {
    return true;
  }
  // `const { href } = u`: the text of the URL object `u`, read at the declaration.
  const taken = node === bare ? destructuredField(node, sourceCode) : null;
  if (
    taken !== null &&
    taken.field === 'href' &&
    !isImportBinding(taken.url) &&
    urlObjectPinned(taken.url, sink, sourceCode, fields, Math.min(readAt, taken.at))
  ) {
    return true;
  }
  // `ALLOWED.includes(new URL(url).hostname)` checks the host without a binding.
  const inlineHost: Subject = (candidate) => {
    const subject = hostFieldSubject(peelStringWrappers(candidate, sourceCode), fields);
    return subject !== null && subjectVariable(subject, sourceCode) === variable;
  };
  const inlineGuarded = guardedBefore(
    sink,
    (test, negated) =>
      negated
        ? failsUnlessChecked(test, inlineHost, regexPinsHost, sourceCode)
        : holdsOnlyIfChecked(test, inlineHost, regexPinsHost, sourceCode),
    (position, scope) => heldUnchanged(variable, position, scope, sink, node, sourceCode),
    sourceCode,
  );
  if (inlineGuarded) {
    return true;
  }
  for (const { binding, readEnd } of hostBindingsOf(variable, sourceCode, fields)) {
    const guarded = guardedBefore(
      sink,
      (test, negated) =>
        negated
          ? failsUnlessChecked(test, binding, regexPinsHost, sourceCode)
          : holdsOnlyIfChecked(test, binding, regexPinsHost, sourceCode),
      (position, scope) =>
        writtenOnlyBefore(binding, position, scope) &&
        heldUnchanged(variable, Math.min(position, readEnd), scope, sink, node, sourceCode),
      sourceCode,
    );
    if (guarded) {
      return true;
    }
  }
  // `const v = u`: a check on `u` counts where `v` took it when `u` changes later.
  const init = constInit(variable);
  return (
    init !== null &&
    hostPinned(
      init,
      takenAt(init, sink, sourceCode),
      sourceCode,
      fields,
      depth + 1,
      Math.min(readAt, init.range[0]),
    )
  );
}

// ---------------------------------------------------------------------------
// Same-site paths and literal tables (redirect targets)
// ---------------------------------------------------------------------------

/**
 * Characters that, right after the leading `/`, would make a path
 * protocol-relative: `/` and `\` (read as `/`), and the tab and line breaks,
 * which the WHATWG URL parser drops from anywhere in the input, so a browser
 * sends `/<tab>/evil.com` to `evil.com`.
 */
const AUTHORITY_OPENERS = '/\\\t\n\r';

function admitsAuthorityOpener(chars: string): boolean {
  return [...AUTHORITY_OPENERS].some((char) => chars.includes(char));
}

/**
 * True when every string the regex accepts starts with one `/` followed by a
 * character that is not `/`, `\`, a tab or a line break, so a redirect to it
 * stays on the site (browsers read `/\host` and `/<tab>/host` as `//host`).
 * Read: `^/` or `^\/`, then a class or escape that admits none of those
 * characters (and is not made optional), or a negated class that excludes all
 * of them. What follows does not matter; a `|` anywhere, or the `m` flag,
 * rejects the pattern.
 */
export function regexPinsLocalPath(pattern: string, flags: string): boolean {
  if (flags.includes('m') || flags.includes('v')) {
    return false;
  }
  const head = /^\^\\?\//u.exec(pattern);
  if (head === null) {
    return false;
  }
  const rest = pattern.slice(head[0].length);
  const lookahead = /^\(\?!((?:\[[^\]]*\])|(?:\\.(?:\|\\.)*))\)/u.exec(rest);
  if (lookahead !== null) {
    return lookaheadPinsLocalPath(lookahead[1] ?? '', rest.slice(lookahead[0].length));
  }
  if (rest.includes('|')) {
    return false;
  }
  if (rest.startsWith('[^')) {
    const end = classEnd(rest, 0);
    if (end === -1) {
      return false;
    }
    const excluded = classCharacters(rest.slice(2, end));
    // `?`, `*`, `{0}`, `{00}` or `{0,n}` after the class would make it optional.
    return (
      excluded !== null &&
      [...AUTHORITY_OPENERS].every((char) => excluded.includes(char)) &&
      !/^(?:[?*]|\{0+(?:,\d*)?\})/u.test(rest.slice(end + 1))
    );
  }
  // The tokens say where the first character ends, whatever escape spells it
  // (`\x61` is one character written in four), and whether a quantifier makes
  // it optional.
  const tokens = tokenize(rest);
  const first = tokens?.[0];
  const next = tokens?.[1];
  return (
    first?.kind === 'chars' &&
    !admitsAuthorityOpener(first.chars ?? '') &&
    !(next?.kind === 'quantifier' && next.optional === true)
  );
}

/**
 * For `^\/(?!L)R`: true when every character an opener (`/`, `\`, a tab or a
 * line break) could be is refused by the lookahead `L` (a class or `\/|\\`)
 * or cannot be the first character of `R`. `R` must be plain character tokens
 * up to the closing `$`.
 */
function lookaheadPinsLocalPath(refusedSource: string, rest: string): boolean {
  let refused: string | null;
  if (refusedSource.startsWith('[')) {
    refused = refusedSource.startsWith('[^') ? null : classCharacters(refusedSource.slice(1, -1));
  } else {
    const escapes = refusedSource.split('|').map((part) => escapeCharacters(part.charAt(1)));
    refused = escapes.every((chars) => chars?.length === 1) ? escapes.join('') : null;
  }
  const tokens = tokenize(rest);
  const last = tokens?.at(-1);
  if (refused === null || tokens === null || last?.kind !== 'anchor' || last.chars !== '$') {
    return false;
  }
  const body = tokens.slice(0, -1);
  if (body.some((token) => token.kind !== 'chars' && token.kind !== 'quantifier')) {
    return false;
  }
  const first = firstCharacters(body);
  return (
    first !== null &&
    [...AUTHORITY_OPENERS].every((char) => refused.includes(char) || !first.includes(char))
  );
}

/** `x.startsWith('lit')` on the subject, or `x.includes('lit')` when `method` says so. */
function stringCall(
  node: TSESTree.Node,
  subject: Subject,
  method: string,
  literal: string,
  sourceCode: SourceCode,
): boolean {
  const call = memberCall(node, method);
  if (call === null || call.callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const argument = unwrap(call.arguments[0] as TSESTree.Node);
  return (
    readsVariable(call.callee.object, subject, sourceCode) &&
    argument.type === AST_NODE_TYPES.Literal &&
    argument.value === literal
  );
}

/**
 * True when `node` reads the subject binding itself (or a value that holds it
 * through exact moves, see {@link carriesSubject}), not through `String(x)` or
 * a template. A bare `x` may be an array (`?next[]=` in Express), where
 * `includes` compares whole elements, while `String(x)` is always a string.
 */
function readsBare(node: TSESTree.Node, subject: Subject, sourceCode: SourceCode): boolean {
  const inner = unwrap(node);
  return (
    typeof subject !== 'function' &&
    peelStringWrappers(inner, sourceCode) === inner &&
    readsVariable(inner, subject, sourceCode)
  );
}

/** The receiver of `<receiver>.<method>(...)`, or null. */
function methodReceiver(node: TSESTree.Node, method: string): TSESTree.Node | null {
  const call = memberCall(node, method);
  return call !== null && call.callee.type === AST_NODE_TYPES.MemberExpression
    ? call.callee.object
    : null;
}

/**
 * What a positive term proves: `x.startsWith('/')` (`slashBare` when it reads
 * the bare `x`, which throws unless `x` is a string), or a local-path regex test.
 */
function localPathParts(
  term: TSESTree.Node,
  subject: Subject,
  sourceCode: SourceCode,
): { slash: boolean; slashBare: boolean; regex: boolean } {
  const inner = unwrap(term);
  const test = memberCall(inner, 'test');
  let regex = false;
  if (
    test !== null &&
    test.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(test.arguments[0] as TSESTree.Node, subject, sourceCode)
  ) {
    const literal = regexOf(test.callee.object, sourceCode);
    regex = literal !== null && regexPinsLocalPath(literal.pattern, literal.flags);
  }
  const slash = stringCall(inner, subject, 'startsWith', '/', sourceCode);
  const receiver = methodReceiver(inner, 'startsWith');
  return {
    slash,
    slashBare: slash && receiver !== null && readsBare(receiver, subject, sourceCode),
    regex,
  };
}

/**
 * The characters a refused term rules out right after the leading `/`:
 * `x.startsWith('/<c>')`, `x.includes('<c>')`, or a test with an unanchored
 * one-class regex (`/[\s\\]/.test(x)`, no `g` or `y` flag, which would make the
 * test start past index 0), which matches any string holding one of its
 * characters. `bareIncludes` holds the characters refused only by `includes`
 * on the bare `x`, which counts only once `x` is known to be a string: on an
 * array, `['/\t/evil.com'].includes('\t')` is false. `startsWith` throws on an
 * array and a regex test reads `String(x)`, so those always count.
 */
function refusedOpeners(
  term: TSESTree.Node,
  subject: Subject,
  sourceCode: SourceCode,
): { chars: string; bareIncludes: string } {
  const inner = unwrap(term);
  let out = '';
  let bareIncludes = '';
  const includesReceiver = methodReceiver(inner, 'includes');
  const bare = includesReceiver !== null && readsBare(includesReceiver, subject, sourceCode);
  for (const char of AUTHORITY_OPENERS) {
    if (stringCall(inner, subject, 'startsWith', `/${char}`, sourceCode)) {
      out += char;
    } else if (stringCall(inner, subject, 'includes', char, sourceCode)) {
      if (bare) {
        bareIncludes += char;
      } else {
        out += char;
      }
    }
  }
  const test = memberCall(inner, 'test');
  if (
    test !== null &&
    test.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(test.arguments[0] as TSESTree.Node, subject, sourceCode)
  ) {
    const literal = regexOf(test.callee.object, sourceCode);
    const tokens =
      literal === null || /[gyv]/u.test(literal.flags) ? null : tokenize(literal.pattern);
    const only = tokens?.length === 1 ? tokens[0] : undefined;
    if (only?.kind === 'chars') {
      out += only.chars ?? '';
    }
  }
  return { chars: out, bareIncludes };
}

/**
 * True when `test` is false whenever the subject is not a same-site path
 * (`negated`: the `if` exits when it is true), read as:
 *   !re.test(x)                                     with a local-path regex, or
 *   !x.startsWith('/') || x.startsWith('//') || x.startsWith('/\\')
 *     || x.includes('\t') || x.includes('\n') || x.includes('\r')
 * where each refused character after the `/` may be ruled out with
 * `startsWith('/<c>')`, `includes('<c>')` or a one-class regex
 * (`/[\s\\]/.test(x)`). The tab and line breaks count because browsers drop
 * them, so `/<tab>/evil.com` goes to `evil.com`. For an `if` around the sink,
 * the positive forms are joined with `&&`.
 */
function isLocalPathGuard(
  test: TSESTree.Node,
  negated: boolean,
  subject: Subject,
  sourceCode: SourceCode,
): boolean {
  const terms = flattenLogical(test, negated ? '||' : '&&');
  let slash = false;
  let slashBare = false;
  let refused = '';
  let bareIncludes = '';
  for (const term of terms) {
    const inner = unwrap(term);
    const positive = negated
      ? inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!'
        ? inner.argument
        : null
      : inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!'
        ? null
        : inner;
    const refusedTerm = negated
      ? inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!'
        ? null
        : inner
      : inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!'
        ? inner.argument
        : null;
    if (positive !== null) {
      const parts = localPathParts(positive, subject, sourceCode);
      if (parts.regex) {
        return true;
      }
      slash ||= parts.slash;
      slashBare ||= parts.slashBare;
    }
    if (refusedTerm !== null) {
      const openers = refusedOpeners(refusedTerm, subject, sourceCode);
      refused += openers.chars;
      bareIncludes += openers.bareIncludes;
    }
  }
  // A bare `x.startsWith('/')` throws unless `x` is a string, which makes a
  // bare `x.includes(c)` a string search too.
  const all = slashBare ? refused + bareIncludes : refused;
  return slash && [...AUTHORITY_OPENERS].every((char) => all.includes(char));
}

/**
 * True when the URL `node`, used at `sink`, is a same-site path: a binding the
 * function checked before the sink with a local-path regex
 * ({@link regexPinsLocalPath}) or with `startsWith('/')` while refusing `//`,
 * `/\` and a tab or line break after the `/` (see {@link isLocalPathGuard}),
 * and not written after the check.
 */
export function isSameSitePath(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const inner = peelStringWrappers(node, sourceCode);
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = variableOf(inner, sourceCode);
  if (variable === null || isImportBinding(variable)) {
    return false;
  }
  if (
    guardedBefore(
      sink,
      (test, negated) => isLocalPathGuard(test, negated, variable, sourceCode),
      (position, scope) =>
        heldUnchanged(variable, Math.min(position, inner.range[0]), scope, sink, inner, sourceCode),
      sourceCode,
    )
  ) {
    return true;
  }
  const init = constInit(variable);
  return init !== null && init !== node && isSameSitePath(init, takenAt(init, sink, sourceCode), sourceCode);
}

const READ_ONLY_TABLE_CACHE = new WeakMap<Variable, boolean>();

/** True when every use of a `const` table only reads it: `T[k]`, `T.k`, `T.get(k)`, `k in T`, `Object.hasOwn(T, k)`. */
function isReadOnlyTable(variable: Variable): boolean {
  const cached = READ_ONLY_TABLE_CACHE.get(variable);
  if (cached !== undefined) {
    return cached;
  }
  const result = computeIsReadOnlyTable(variable);
  READ_ONLY_TABLE_CACHE.set(variable, result);
  return result;
}

function computeIsReadOnlyTable(variable: Variable): boolean {
  const def = variable.defs[0];
  if (def?.type !== 'Variable' || isReachableElsewhere(variable)) {
    return false;
  }
  return variable.references.every((reference) => {
    if (reference.init === true) {
      return true;
    }
    const identifier = reference.identifier;
    const parent = identifier.parent;
    if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === identifier) {
      const use = parent.parent;
      if (
        (use.type === AST_NODE_TYPES.AssignmentExpression && use.left === parent) ||
        use.type === AST_NODE_TYPES.UpdateExpression ||
        (use.type === AST_NODE_TYPES.UnaryExpression && use.operator === 'delete')
      ) {
        return false;
      }
      if (use.type === AST_NODE_TYPES.CallExpression && use.callee === parent) {
        return (
          !parent.computed &&
          parent.property.type === AST_NODE_TYPES.Identifier &&
          ['get', 'has', 'hasOwnProperty'].includes(parent.property.name)
        );
      }
      return true;
    }
    if (
      parent?.type === AST_NODE_TYPES.BinaryExpression &&
      parent.operator === 'in' &&
      parent.right === identifier
    ) {
      return true;
    }
    return (
      parent?.type === AST_NODE_TYPES.CallExpression &&
      parent.arguments[0] === identifier &&
      parent.callee.type === AST_NODE_TYPES.MemberExpression &&
      !parent.callee.computed &&
      parent.callee.object.type === AST_NODE_TYPES.Identifier &&
      parent.callee.object.name === 'Object' &&
      parent.callee.property.type === AST_NODE_TYPES.Identifier &&
      parent.callee.property.name === 'hasOwn'
    );
  });
}

function literalValues(node: TSESTree.Node): boolean {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.ObjectExpression) {
    return (
      inner.properties.length > 0 &&
      inner.properties.every(
        (property) =>
          property.type === AST_NODE_TYPES.Property &&
          !property.computed &&
          property.kind === 'init' &&
          !property.method &&
          isStaticLiteral(property.value),
      )
    );
  }
  if (
    inner.type === AST_NODE_TYPES.NewExpression &&
    inner.callee.type === AST_NODE_TYPES.Identifier &&
    inner.callee.name === 'Map'
  ) {
    const [entries] = inner.arguments;
    return (
      entries?.type === AST_NODE_TYPES.ArrayExpression &&
      entries.elements.length > 0 &&
      entries.elements.every(
        (entry) =>
          entry?.type === AST_NODE_TYPES.ArrayExpression &&
          entry.elements.length === 2 &&
          entry.elements.every(
            (part) =>
              part !== null && part.type !== AST_NODE_TYPES.SpreadElement && isStaticLiteral(part),
          ),
      )
    );
  }
  return false;
}

/**
 * True when `node` is read from an in-file table of literals, so it can only
 * be one of the values the author wrote (or `undefined`): `TABLE[key]`,
 * `TABLE.key` or `MAP.get(key)` where the table is a `const` object or
 * `new Map([...])` of literal values that is never exported or changed. A
 * literal fallback (`TABLE[key] ?? '/'`) and `const` aliases are followed.
 */
export function isLiteralTableRead(
  node: TSESTree.Node,
  sourceCode: SourceCode,
  depth = 0,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const inner = peelStringWrappers(node, sourceCode);
  if (inner.type === AST_NODE_TYPES.LogicalExpression) {
    const side = (part: TSESTree.Node): boolean =>
      isStaticLiteral(part) || isLiteralTableRead(part, sourceCode, depth + 1);
    return side(inner.left) && side(inner.right);
  }
  if (inner.type === AST_NODE_TYPES.Identifier) {
    const variable = variableOf(inner, sourceCode);
    const init = variable === null ? null : constInit(variable);
    return init !== null && isLiteralTableRead(init, sourceCode, depth + 1);
  }
  let table: TSESTree.Node | null = null;
  if (inner.type === AST_NODE_TYPES.MemberExpression) {
    table = inner.object;
  } else {
    const get = memberCall(inner, 'get');
    if (get !== null && get.callee.type === AST_NODE_TYPES.MemberExpression) {
      table = get.callee.object;
    }
  }
  const tableNode = table === null ? null : unwrap(table);
  if (tableNode?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = variableOf(tableNode, sourceCode);
  const init = variable === null ? null : constInit(variable);
  if (variable === null || init === null || !literalValues(init) || !isReadOnlyTable(variable)) {
    return false;
  }
  // `TABLE.key` on an object, `MAP.get(k)` on a Map; a computed read on a Map is not a lookup.
  const isMap = unwrap(init).type === AST_NODE_TYPES.NewExpression;
  return isMap
    ? inner.type === AST_NODE_TYPES.CallExpression
    : inner.type === AST_NODE_TYPES.MemberExpression;
}

/** For `u.href` or `u.toString()`, the `u`; any other node as it is. */
function urlObjectOf(node: TSESTree.Node): TSESTree.Node {
  const inner = unwrap(node);
  if (
    inner.type === AST_NODE_TYPES.MemberExpression &&
    !inner.computed &&
    inner.property.type === AST_NODE_TYPES.Identifier &&
    inner.property.name === 'href'
  ) {
    return inner.object;
  }
  if (
    inner.type === AST_NODE_TYPES.CallExpression &&
    inner.arguments.length === 0 &&
    inner.callee.type === AST_NODE_TYPES.MemberExpression &&
    !inner.callee.computed &&
    inner.callee.property.type === AST_NODE_TYPES.Identifier &&
    inner.callee.property.name === 'toString'
  ) {
    return inner.callee.object;
  }
  return node;
}

/** True when a fresh global `new URL(...)` is all the binding is ever set to. */
function isNewUrl(node: TSESTree.Node | null | undefined, sourceCode: SourceCode): boolean {
  const created = node == null ? null : unwrap(node);
  return (
    created?.type === AST_NODE_TYPES.NewExpression && isGlobal(created.callee, 'URL', sourceCode)
  );
}

/**
 * True when every value the binding is given is a `new URL(...)`: a `const`, or
 * a `let` set only in plain assignments (`try { u = new URL(x, base) } catch {
 * u = new URL(FALLBACK) }`).
 */
function holdsOnlyUrls(variable: Variable, sourceCode: SourceCode): boolean {
  const init = constInit(variable);
  if (init !== null) {
    return isNewUrl(init, sourceCode);
  }
  const def = variable.defs[0];
  if (
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const writes = variable.references.filter((reference) => reference.isWrite());
  return (
    writes.length > 0 &&
    writes.every((reference) => {
      const parent = reference.identifier.parent;
      return (
        (reference.init === true ||
          (parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.operator === '=')) &&
        isNewUrl(reference.writeExpr, sourceCode)
      );
    })
  );
}

/**
 * True when `variable` is a `const` holding `new URL(...)` whose `hostname`
 * (or `host` / `origin`) the function checked against an allowlist before the
 * sink, with no change to the URL object after the check (`u.host = x` is a
 * change) or after `readAt`, where its text was read:
 * `const u = new URL(x); if (!HOSTS.has(u.hostname)) return; get(u)`.
 */
function urlObjectPinned(
  variable: Variable,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
  fields: ReadonlySet<string>,
  readAt: number,
): boolean {
  if (!holdsOnlyUrls(variable, sourceCode)) {
    return false;
  }
  const hostOfUrl: Subject = (candidate) =>
    candidate.type === AST_NODE_TYPES.MemberExpression &&
    !candidate.computed &&
    candidate.property.type === AST_NODE_TYPES.Identifier &&
    fields.has(candidate.property.name) &&
    subjectVariable(candidate.object, sourceCode) === variable;
  return guardedBefore(
    sink,
    (test, negated) =>
      negated
        ? failsUnlessChecked(test, hostOfUrl, regexPinsHost, sourceCode)
        : holdsOnlyIfChecked(test, hostOfUrl, regexPinsHost, sourceCode),
    (position, scope) => writtenOnlyBefore(variable, Math.min(position, readAt), scope, sink, sourceCode),
    sourceCode,
  );
}

/** A field read from an object held in a binding: `u.pathname`, or `pathname` of `const { pathname } = u`. */
interface FieldRead {
  /** The binding that holds the object. */
  readonly url: Variable;
  readonly field: string;
  /** Where the read runs. */
  readonly at: number;
}

/**
 * For a name bound by `const { href } = u` or `const { pathname: p } = u` (a
 * fixed key directly in the pattern, with no default value), the binding `u`,
 * the key and where the read runs. Null for anything else: a default
 * (`{ href = raw }`), a nested pattern, a rest element, a computed key, a
 * `let` or `var`, or a source that is not a plain name.
 */
function destructuredField(node: TSESTree.Identifier, sourceCode: SourceCode): FieldRead | null {
  const variable = variableOf(node, sourceCode);
  const def = variable?.defs[0];
  if (
    variable === null ||
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    def.node.init === null
  ) {
    return null;
  }
  const property = def.node.id.properties.find(
    (candidate) => candidate.type === AST_NODE_TYPES.Property && candidate.value === def.name,
  );
  if (property?.type !== AST_NODE_TYPES.Property || property.computed) {
    return null;
  }
  const field =
    property.key.type === AST_NODE_TYPES.Identifier
      ? property.key.name
      : property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string'
        ? property.key.value
        : null;
  const source = unwrap(def.node.init);
  const url = source.type === AST_NODE_TYPES.Identifier ? variableOf(source, sourceCode) : null;
  return field === null || url === null ? null : { url, field, at: def.node.range[0] };
}

/** The field a node reads from an object held in a binding (see {@link FieldRead}), or null. */
function fieldRead(node: TSESTree.Node, sourceCode: SourceCode): FieldRead | null {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.Identifier) {
    return destructuredField(inner, sourceCode);
  }
  if (
    inner.type !== AST_NODE_TYPES.MemberExpression ||
    inner.computed ||
    inner.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const url = subjectVariable(inner.object, sourceCode);
  return url === null ? null : { url, field: inner.property.name, at: inner.range[0] };
}

// ---------------------------------------------------------------------------
// Redirect targets built from checked parts
// ---------------------------------------------------------------------------

/** A `scheme://host` origin with nothing after the host. */
const ORIGIN_ONLY = /^https?:\/\/[^/?#@\\\s]+$/iu;

/**
 * The pieces of a string built with `+` or a template, in order: static text
 * (from literals, quasis and `const` string literals) and the runtime values.
 * Empty text is dropped, so two adjacent values stay adjacent.
 */
function stringSegments(node: TSESTree.Node, sourceCode: SourceCode): (string | TSESTree.Node)[] {
  const out: (string | TSESTree.Node)[] = [];
  const push = (text: string): void => {
    if (text === '') {
      return;
    }
    const last = out.at(-1);
    if (typeof last === 'string') {
      out[out.length - 1] = last + text;
    } else {
      out.push(text);
    }
  };
  const collect = (part: TSESTree.Node): void => {
    const inner = unwrap(part);
    if (inner.type === AST_NODE_TYPES.TemplateLiteral) {
      inner.quasis.forEach((quasi, index) => {
        push(quasi.value.cooked ?? '');
        const expression = inner.expressions[index];
        if (expression !== undefined) {
          collect(expression);
        }
      });
    } else if (inner.type === AST_NODE_TYPES.BinaryExpression && inner.operator === '+') {
      collect(inner.left);
      collect(inner.right);
    } else if (stringPieces(inner, sourceCode) !== null) {
      // `'https://app.example.com'.concat(path)`, `[a, b].join('')`.
      for (const piece of stringPieces(inner, sourceCode) ?? []) {
        if (typeof piece === 'string') {
          push(piece);
        } else {
          collect(piece);
        }
      }
    } else {
      const resolved = resolveConst(inner, sourceCode);
      if (resolved.type === AST_NODE_TYPES.Literal && typeof resolved.value === 'string') {
        push(resolved.value);
      } else {
        out.push(inner);
      }
    }
  };
  collect(node);
  return out;
}

/**
 * True when `node` is a binding checked against a literal allowlist before
 * `sink` (`if (!ALLOWED.has(x)) return`), so it holds one of the values the
 * author wrote. Regex checks do not count here.
 */
function isAllowlisted(node: TSESTree.Node, sink: TSESTree.Node, sourceCode: SourceCode): boolean {
  const inner = peelStringWrappers(node, sourceCode);
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = variableOf(inner, sourceCode);
  return (
    variable !== null && variableGuarded(variable, inner, sink, () => false, sourceCode)
  );
}

/**
 * True for a value checked against a literal allowlist, alone or followed by
 * text that starts a query or a fragment (`${target}?from=${page}`), which
 * cannot move the host the allowlisted value names.
 */
export function isAllowlistedTarget(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const [first, second] = stringSegments(node, sourceCode);
  return (
    first !== undefined &&
    typeof first !== 'string' &&
    flowSteps(first, sink, sourceCode).some((step) => isAllowlisted(step.node, step.sink, sourceCode)) &&
    (second === undefined || (typeof second === 'string' && /^[?#]/u.test(second)))
  );
}

/** True when the value is known to start with `/` at `sink`. */
function startsWithSlash(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
  depth: number,
): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  const inner = peelStringWrappers(node, sourceCode);
  if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      startsWithSlash(inner.consequent, inner.consequent, sourceCode, depth + 1) &&
      startsWithSlash(inner.alternate, inner.alternate, sourceCode, depth + 1)
    );
  }
  const first = stringSegments(inner, sourceCode)[0];
  if (typeof first === 'string') {
    return first.startsWith('/');
  }
  if (first !== inner && first !== undefined) {
    return startsWithSlash(first, sink, sourceCode, depth + 1);
  }
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = variableOf(inner, sourceCode);
  if (variable === null || isImportBinding(variable)) {
    return false;
  }
  const slashTerm = (term: TSESTree.Node): boolean =>
    stringCall(term, variable, 'startsWith', '/', sourceCode) ||
    localPathParts(term, variable, sourceCode).regex;
  const guarded = guardedBefore(
    sink,
    (test, negated) =>
      negated
        ? flattenLogical(test, '||').some(
            (term) =>
              term.type === AST_NODE_TYPES.UnaryExpression &&
              term.operator === '!' &&
              slashTerm(term.argument),
          )
        : flattenLogical(test, '&&').some(slashTerm),
    (position, scope) =>
        heldUnchanged(variable, Math.min(position, inner.range[0]), scope, sink, inner, sourceCode),
    sourceCode,
  );
  if (guarded) {
    return true;
  }
  const init = constInit(variable);
  return init !== null && startsWithSlash(init, init, sourceCode, depth + 1);
}

/**
 * True for a literal origin with no path followed by a value that starts with
 * `/` (`'https://app.example.com' + (local ? next : '/')`): the host is fixed
 * by the literal, so `//` or `/\` after it only changes the path.
 */
export function isFixedOriginPath(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const [first, second] = stringSegments(node, sourceCode);
  if (typeof first !== 'string' || second === undefined) {
    return false;
  }
  if (ORIGIN_ONLY.test(first)) {
    return typeof second === 'string'
      ? second.startsWith('/')
      : flowSteps(second, second, sourceCode).some((step) =>
          startsWithSlash(step.node, step.sink, sourceCode, 0),
        );
  }
  return false;
}

/** `u.<field>` for the given binding. */
function urlField(
  node: TSESTree.Node,
  url: Variable,
  field: string,
  sourceCode: SourceCode,
): boolean {
  const inner = unwrap(node);
  return (
    inner.type === AST_NODE_TYPES.MemberExpression &&
    !inner.computed &&
    inner.property.type === AST_NODE_TYPES.Identifier &&
    inner.property.name === field &&
    subjectVariable(inner.object, sourceCode) === url
  );
}

/** `u.origin === ORIGIN` (or `!==` when `negated`) against a literal origin. */
function originComparison(
  term: TSESTree.Node,
  url: Variable,
  negated: boolean,
  sourceCode: SourceCode,
): boolean {
  const inner = unwrap(term);
  if (
    inner.type !== AST_NODE_TYPES.BinaryExpression ||
    inner.operator !== (negated ? '!==' : '===')
  ) {
    return false;
  }
  const literalOrigin = (side: TSESTree.Node): boolean => {
    const resolved = resolveConst(side, sourceCode);
    return (
      resolved.type === AST_NODE_TYPES.Literal &&
      typeof resolved.value === 'string' &&
      ORIGIN_ONLY.test(resolved.value)
    );
  };
  return (
    (urlField(inner.left, url, 'origin', sourceCode) && literalOrigin(inner.right)) ||
    (urlField(inner.right, url, 'origin', sourceCode) && literalOrigin(inner.left))
  );
}

/** `u.pathname.startsWith('//')`. */
function doubleSlashPath(term: TSESTree.Node, url: Variable, sourceCode: SourceCode): boolean {
  const call = memberCall(unwrap(term), 'startsWith');
  const argument = call?.arguments[0];
  return (
    call !== null &&
    call.callee.type === AST_NODE_TYPES.MemberExpression &&
    urlField(call.callee.object, url, 'pathname', sourceCode) &&
    argument?.type === AST_NODE_TYPES.Literal &&
    argument.value === '//'
  );
}

/**
 * True for `u.pathname` (optionally followed by `u.search`, `u.hash` and
 * literal text) of a URL object whose origin was compared to a literal origin
 * and whose path was refused when it starts with `//`, before the sink and
 * with no change to the URL after the check or after the parts were read:
 * `const ok = u.origin === ORIGIN && !u.pathname.startsWith('//')`, then
 * `ok ? u.pathname + u.search : '/'`. A part may also be a name bound by
 * `const { pathname, search } = u`.
 */
export function isSameOriginUrlPath(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const segments = stringSegments(node, sourceCode);
  const first = segments[0];
  if (first === undefined || typeof first === 'string') {
    return false;
  }
  // Each part is read where it came from (`const p = u.pathname`, `forward(u.search)`),
  // and judged where that step says: where `u` was read when it changes later.
  const along = (part: TSESTree.Node): FlowStep[] => flowSteps(part, sink, sourceCode);
  return along(first).some((step) => {
    const field = unwrap(step.node);
    // The other parts count only when read at the same place as the path.
    const sameRead = (part: TSESTree.Node): TSESTree.Node[] =>
      along(part)
        .filter((other) => other.sink === step.sink)
        .map((other) => unwrap(other.node));
    const path = fieldRead(field, sourceCode);
    return path !== null && sameOriginPathFrom(path, segments.slice(1), sameRead, step.sink, sourceCode);
  });
}

/**
 * {@link isSameOriginUrlPath} for one reading of the first part: `u.pathname`,
 * or `pathname` of `const { pathname } = u`. The URL must not change after the
 * earliest of the reads either (`const p = u.pathname; u.pathname = '/'`
 * leaves `p` unchecked).
 */
function sameOriginPathFrom(
  path: FieldRead,
  rest: readonly (string | TSESTree.Node)[],
  along: (part: TSESTree.Node) => TSESTree.Node[],
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const url = path.url;
  if (isImportBinding(url) || !holdsOnlyUrls(url, sourceCode) || path.field !== 'pathname') {
    return false;
  }
  let readAt = path.at;
  for (const segment of rest) {
    if (typeof segment === 'string') {
      continue;
    }
    const part = along(segment)
      .map((node) => fieldRead(node, sourceCode))
      .find((read) => read !== null && read.url === url && (read.field === 'search' || read.field === 'hash'));
    if (part === null || part === undefined) {
      return false;
    }
    readAt = Math.min(readAt, part.at);
  }
  return guardedBefore(
    sink,
    (test, negated) => {
      const terms = flattenLogical(test, negated ? '||' : '&&');
      const origin = terms.some((term) => originComparison(term, url, negated, sourceCode));
      const double = terms.some((term) => {
        const inner = unwrap(term);
        if (negated) {
          return doubleSlashPath(inner, url, sourceCode);
        }
        return (
          inner.type === AST_NODE_TYPES.UnaryExpression &&
          inner.operator === '!' &&
          doubleSlashPath(inner.argument, url, sourceCode)
        );
      });
      return origin && double;
    },
    (position, scope) => writtenOnlyBefore(url, Math.min(position, readAt), scope),
    sourceCode,
  );
}

// ---------------------------------------------------------------------------
// Checked member expressions
// ---------------------------------------------------------------------------

/** `req.params.name` as its root binding and property names, or null for a computed or odd chain. */
function memberPath(node: TSESTree.Node): { root: TSESTree.Identifier; path: string[] } | null {
  const path: string[] = [];
  let current: TSESTree.Node = node;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
      continue;
    }
    current = unwrap(current);
    if (current.type === AST_NODE_TYPES.Identifier) {
      return path.length > 0 ? { root: current, path: path.reverse() } : null;
    }
    if (current.type !== AST_NODE_TYPES.MemberExpression) {
      return null;
    }
    if (!current.computed && current.property.type === AST_NODE_TYPES.Identifier) {
      path.push(current.property.name);
    } else if (
      current.computed &&
      current.property.type === AST_NODE_TYPES.Literal &&
      typeof current.property.value === 'string'
    ) {
      path.push(current.property.value);
    } else {
      return null;
    }
    current = current.object;
  }
  return null;
}

/** True when `node` is changed in place: assigned, updated, deleted or the target of `Object.assign`. */
function isWriteTarget(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  let outer: TSESTree.Node = node;
  while (
    outer.parent !== undefined &&
    (outer.parent.type === AST_NODE_TYPES.ChainExpression ||
      outer.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      outer.parent.type === AST_NODE_TYPES.TSAsExpression)
  ) {
    outer = outer.parent;
  }
  const use = outer.parent;
  if (use === undefined) {
    return false;
  }
  if (use.type === AST_NODE_TYPES.AssignmentExpression && use.left === outer) {
    return true;
  }
  if (use.type === AST_NODE_TYPES.UpdateExpression) {
    return true;
  }
  if (use.type === AST_NODE_TYPES.UnaryExpression && use.operator === 'delete') {
    return true;
  }
  if (
    (use.type === AST_NODE_TYPES.ForInStatement || use.type === AST_NODE_TYPES.ForOfStatement) &&
    use.left === outer
  ) {
    return true;
  }
  return (
    use.type === AST_NODE_TYPES.CallExpression &&
    use.arguments[0] === outer &&
    use.callee.type === AST_NODE_TYPES.MemberExpression &&
    !use.callee.computed &&
    isGlobal(use.callee.object, 'Object', sourceCode) &&
    use.callee.property.type === AST_NODE_TYPES.Identifier &&
    (use.callee.property.name === 'assign' || use.callee.property.name === 'defineProperty')
  );
}

/** Type wrappers and optional chains around `node`, which keep the same object. */
function outerObject(node: TSESTree.Node): TSESTree.Node {
  let outer = node;
  while (
    outer.parent !== undefined &&
    (outer.parent.type === AST_NODE_TYPES.ChainExpression ||
      outer.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      outer.parent.type === AST_NODE_TYPES.TSAsExpression ||
      outer.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      outer.parent.type === AST_NODE_TYPES.TSTypeAssertion)
  ) {
    outer = outer.parent;
  }
  return outer;
}

/**
 * True when the object `node` is only looked at where it stands: tested
 * (`if (req.params)`, `typeof req.body`, `!req.query`), compared, or left as
 * a bare statement. Any other use hands the object on (an alias, a call
 * argument, a spread, a return), and whoever receives it can change it.
 */
function onlyInspected(node: TSESTree.Node): boolean {
  const use = node.parent;
  if (use === undefined) {
    return true;
  }
  switch (use.type) {
    case AST_NODE_TYPES.UnaryExpression:
      return use.operator !== 'delete';
    case AST_NODE_TYPES.BinaryExpression:
    case AST_NODE_TYPES.ExpressionStatement:
      return true;
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return use.test === node;
    case AST_NODE_TYPES.LogicalExpression:
      // `req.query && x` yields `req.query` only when it is falsy.
      return use.left === node && use.operator === '&&';
    default:
      return false;
  }
}

/** The property name a member step reads, or null for a computed key that is not a string literal. */
function stepName(member: TSESTree.MemberExpression): string | null {
  if (!member.computed && member.property.type === AST_NODE_TYPES.Identifier) {
    return member.property.name;
  }
  return member.property.type === AST_NODE_TYPES.Literal && typeof member.property.value === 'string'
    ? member.property.value
    : null;
}

/**
 * True when a reference to the root of `path` can change the member at the
 * end of `path`: it writes the member or an object on its path (through type
 * wrappers, optional chains and computed keys, which may name any step), or
 * hands one of those objects on (`const p = req.params`, `mutate(req)`,
 * `const { params } = req`), after which writes through the alias are not seen.
 */
function changesMember(
  reference: Reference,
  path: readonly string[],
  sourceCode: SourceCode,
): boolean {
  return memberChange(reference, path, sourceCode) !== null;
}

/** Where a reference may change a member, as {@link changesMember} reads it. */
interface MemberChange {
  /** The object on the path that is written or handed on. */
  readonly at: TSESTree.Node;
  /** The keys from that object down to the member. */
  readonly rest: readonly string[];
  /** True for a write where it stands. */
  readonly writes: boolean;
}

function memberChange(
  reference: Reference,
  path: readonly string[],
  sourceCode: SourceCode,
): MemberChange | null {
  if (reference.isWrite() && reference.init !== true) {
    return { at: reference.identifier, rest: path, writes: false };
  }
  let current: TSESTree.Node = reference.identifier;
  for (let index = 0; ; index += 1) {
    current = outerObject(current);
    if (isWriteTarget(current, sourceCode)) {
      return { at: current, rest: path.slice(index), writes: true };
    }
    const parent = current.parent;
    if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === current) {
      if (index >= path.length) {
        // A read inside the member's own value.
        return null;
      }
      const name = stepName(parent);
      if (name !== null && name !== path[index]) {
        // Another branch of the object (`req.get(...)`, `req.params.other`).
        return null;
      }
      // The same step, or a computed key that may name it (`req.params[k] = x`).
      current = parent;
      continue;
    }
    // Whoever receives the member itself cannot give the request another one. Changing it in
    // place is asked apart (see `isAllowlistedMember`).
    return index < path.length && !onlyInspected(current)
      ? { at: current, rest: path.slice(index), writes: false }
      : null;
  }
}

/**
 * True when a guard accepted by `guardFor` runs before `sink` on the member
 * expression `node` (`req.params.name`), and `holds` agrees that the member at
 * that path is the same from there on. `guardFor` is given a test for reads of
 * the same member.
 */
function memberGuarded(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  guardFor: (isSameMember: (candidate: TSESTree.Node) => boolean) => GuardTest,
  holds: (path: readonly string[], position: number, scope: Scope | null) => boolean,
  sourceCode: SourceCode,
): boolean {
  const target = memberPath(node);
  const root = target === null ? null : variableOf(target.root, sourceCode);
  if (target === null || root === null || isImportBinding(root)) {
    return false;
  }
  const isSameMember = (candidate: TSESTree.Node): boolean => {
    const path = memberPath(candidate);
    return (
      path !== null &&
      variableOf(path.root, sourceCode) === root &&
      path.path.length === target.path.length &&
      path.path.every((name, index) => name === target.path[index])
    );
  };
  const isGuard = guardFor(isSameMember);
  return (
    guardedBefore(sink, isGuard, () => true, sourceCode) &&
    guardedBefore(sink, isGuard, (position, scope) => holds(target.path, position, scope), sourceCode)
  );
}

/**
 * True when the member expression `node` was checked against a literal
 * allowlist before `sink` (`if (!NAMES.includes(req.params.name)) return`) and
 * nothing can change that member, or any object on its path, anywhere: a write
 * (`req.params.name = x`, `req.params[k] = x`, `(req.params as P).name = x`,
 * `req.params = {}`, `Object.assign(req.params, x)`), or an object on the path
 * handed on to code this check cannot follow (`const p = req.params;
 * p.name = x`, `mutate(req)`). Regex checks do not count. A loose comparison
 * (`req.query.n != 'a'`) lets the array `['a']` through, so for a raw request
 * field it counts only when nothing can change such an array in place between
 * the check and the use (`req.query.n.push(y)`, `mutate(req.query.n)`).
 */
export function isAllowlistedMember(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
): boolean {
  const root = memberPath(node)?.root;
  const variable = root === undefined ? null : variableOf(root, sourceCode);
  if (variable === null) {
    return false;
  }
  let unwritten: boolean | null = null;
  const isListed = (judge: RegexJudge, holdsText: (position: number) => boolean): boolean =>
    memberGuarded(
      node,
      sink,
      (isSameMember) => (test, negated) =>
        negated
          ? failsUnlessChecked(test, isSameMember, judge, sourceCode)
          : holdsOnlyIfChecked(test, isSameMember, judge, sourceCode),
      (path, position) => {
        unwritten ??= !variable.references.some((reference) => changesMember(reference, path, sourceCode));
        return unwritten && holdsText(position);
      },
      sourceCode,
    );
  return (
    isListed(STRICT_CHECKS, () => true) ||
    isListed(
      () => false,
      (position) => !rawChangeBefore(node, position, sourceCode, stringProofs(sourceCode)),
    )
  );
}

// ---------------------------------------------------------------------------
// Dot segments and plain guards
// ---------------------------------------------------------------------------

/** The string a node holds when it is a literal or an in-file `const` string, else null. */
function literalString(node: TSESTree.Node, sourceCode: SourceCode): string | null {
  const value = unwrap(resolveConst(node, sourceCode));
  if (value.type === AST_NODE_TYPES.Literal && typeof value.value === 'string') {
    return value.value;
  }
  if (value.type === AST_NODE_TYPES.TemplateLiteral && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

/** The string literals of a literal list (`['.', '..']`, frozen or behind a `const`), else null. */
function listStrings(node: TSESTree.Node, sourceCode: SourceCode): string[] | null {
  if (!isLiteralList(node, sourceCode)) {
    return null;
  }
  const resolved = resolveConst(node, sourceCode);
  const list = frozenArgument(resolved, sourceCode) ?? resolved;
  if (list.type !== AST_NODE_TYPES.ArrayExpression) {
    return null;
  }
  return list.elements.flatMap((element) =>
    element !== null && element.type === AST_NODE_TYPES.Literal && typeof element.value === 'string'
      ? [element.value]
      : [],
  );
}

const DOT_SEGMENTS: readonly string[] = ['.', '..'];

/**
 * True when a fresh deny regex (`lastIndex` 0) matches `value` as the test at
 * runtime does. Unlike {@link matchesAny}, which strips `g` and `y` and counts
 * a pattern that does not compile as accepting, this keeps `y`, which anchors
 * the match at index 0 (`/\.$/y.test('..')` is false), drops only `g` (no
 * effect on a first `test` from index 0), and counts a pattern that does not
 * compile here as refusing nothing.
 */
function denyRegexMatches(pattern: string, flags: string, value: string): boolean {
  try {
    return new RegExp(pattern, flags.replace(/g/gu, '')).test(value);
  } catch {
    return false;
  }
}

/** The segments a dot check must refuse: `.` and `..`, plus `''` for a sink that acts on a directory. */
const EMPTY_AND_DOT_SEGMENTS: readonly string[] = ['', '.', '..'];

/** Which of `.` and `..` (and `''`) `x === lit` (or `!==` when `negated`) singles out. */
function comparedDots(
  node: TSESTree.Node,
  subject: Subject,
  negated: boolean,
  sourceCode: SourceCode,
): string[] {
  const inner = unwrap(node);
  if (
    inner.type !== AST_NODE_TYPES.BinaryExpression ||
    !(negated ? ['!==', '!='] : ['===', '==']).includes(inner.operator)
  ) {
    return [];
  }
  const text = readsVariable(inner.left, subject, sourceCode)
    ? literalString(inner.right, sourceCode)
    : readsVariable(inner.right, subject, sourceCode)
      ? literalString(inner.left, sourceCode)
      : null;
  return text !== null && EMPTY_AND_DOT_SEGMENTS.includes(text) ? [text] : [];
}

/**
 * True when a test refuses an empty value: `!x`, `x.length === 0` (or
 * `< 1`), read as true for `''`; with `negated`, a test true only when it is
 * not empty (`x`, `x.length > 0`, `x.length !== 0`).
 */
function emptyRefused(node: TSESTree.Node, subject: Subject, negated: boolean, sourceCode: SourceCode): boolean {
  const inner = unwrap(node);
  if (negated && readsVariable(inner, subject, sourceCode)) {
    return true;
  }
  if (!negated && inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    return readsVariable(inner.argument, subject, sourceCode);
  }
  if (inner.type !== AST_NODE_TYPES.BinaryExpression || inner.left.type === AST_NODE_TYPES.PrivateIdentifier) {
    return false;
  }
  const left = unwrap(inner.left);
  const right = unwrap(inner.right);
  if (
    left.type !== AST_NODE_TYPES.MemberExpression ||
    left.computed ||
    left.property.type !== AST_NODE_TYPES.Identifier ||
    left.property.name !== 'length' ||
    !readsVariable(left.object, subject, sourceCode) ||
    right.type !== AST_NODE_TYPES.Literal
  ) {
    return false;
  }
  const empty = negated
    ? (['>', '!==', '!='].includes(inner.operator) && right.value === 0) ||
      (inner.operator === '>=' && right.value === 1)
    : (['===', '=='].includes(inner.operator) && right.value === 0) ||
      (inner.operator === '<' && right.value === 1);
  return empty;
}

/**
 * Which of `.` and `..` a test is true for, when it reads `subject`:
 * `x === '..'`, `x.startsWith('.')` (both), `x.includes('..')`,
 * `['.', '..'].includes(x)`, or a regex test (`/^\.{1,2}$/.test(x)`).
 */
function refusedDots(node: TSESTree.Node, subject: Subject, sourceCode: SourceCode): string[] {
  const inner = unwrap(node);
  const compared = comparedDots(inner, subject, false, sourceCode);
  if (compared.length > 0) {
    return compared;
  }
  for (const method of ['startsWith', 'includes']) {
    const call = memberCall(inner, method);
    if (
      call !== null &&
      call.callee.type === AST_NODE_TYPES.MemberExpression &&
      readsVariable(call.callee.object, subject, sourceCode)
    ) {
      const text = literalString(call.arguments[0] as TSESTree.Node, sourceCode);
      // `startsWith(t)` and `includes(t)` hold for each dot segment that contains `t`.
      return text === null || text === '' ? [] : DOT_SEGMENTS.filter((dots) => dots.includes(text));
    }
  }
  const includes = memberCall(inner, 'includes');
  if (
    includes !== null &&
    includes.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(includes.arguments[0] as TSESTree.Node, subject, sourceCode)
  ) {
    const list = listStrings(includes.callee.object, sourceCode) ?? [];
    return EMPTY_AND_DOT_SEGMENTS.filter((dots) => list.includes(dots));
  }
  const test = memberCall(inner, 'test');
  if (
    test !== null &&
    test.callee.type === AST_NODE_TYPES.MemberExpression &&
    readsVariable(test.arguments[0] as TSESTree.Node, subject, sourceCode)
  ) {
    const regex = regexOf(test.callee.object, sourceCode);
    // A `g` or `y` regex keeps `lastIndex` between calls, so a shared one
    // (`const DOTS = /^\.{1,2}$/g`) answers `test('..')` true, then false.
    // A literal written at the test is a new object, with `lastIndex` 0, each
    // time the test runs.
    const fresh = unwrap(test.callee.object).type === AST_NODE_TYPES.Literal;
    if (regex === null || (/[gy]/u.test(regex.flags) && !fresh)) {
      return [];
    }
    return EMPTY_AND_DOT_SEGMENTS.filter((dots) => denyRegexMatches(regex.pattern, regex.flags, dots));
  }
  return [];
}

/** Which of `.` and `..` a test is true only without: `x !== '..'`, `!x.startsWith('.')`. */
function admittedOnlyWithoutDots(
  node: TSESTree.Node,
  subject: Subject,
  sourceCode: SourceCode,
): string[] {
  const inner = unwrap(node);
  if (inner.type === AST_NODE_TYPES.UnaryExpression && inner.operator === '!') {
    return refusedDots(inner.argument, subject, sourceCode);
  }
  return comparedDots(inner, subject, true, sourceCode);
}

function coversDots(found: readonly string[], refuseEmpty: boolean): boolean {
  return (refuseEmpty ? EMPTY_AND_DOT_SEGMENTS : DOT_SEGMENTS).every((dots) => found.includes(dots));
}

/**
 * True when the binding `node` reads was refused as both `.` and `..` before
 * `sink`, on every path to it, and is not written after that check:
 * `if (name === '.' || name === '..') return`, `if (name.startsWith('.'))
 * throw ...`, or `if (name !== '.' && name !== '..') { sink }`. A
 * `path.basename` result passes this to be a path segment that stays in its
 * directory: `basename('..')` is `'..'`, and `'.' + name` is `..` when
 * `name` is `.`.
 */
export function isDotSegmentRefused(
  node: TSESTree.Identifier,
  sink: TSESTree.Node,
  sourceCode: SourceCode,
  refuseEmpty = false,
): boolean {
  const variable = variableOf(node, sourceCode);
  if (variable === null || isImportBinding(variable)) {
    return false;
  }
  const empty = (term: TSESTree.Node, negated: boolean): string[] =>
    refuseEmpty && emptyRefused(term, variable, negated, sourceCode) ? [''] : [];
  return guardedBefore(
    sink,
    (test, negated) =>
      coversDots(
        negated
          ? flattenLogical(test, '||').flatMap((term) => [
              ...refusedDots(term, variable, sourceCode),
              ...empty(term, false),
            ])
          : flattenLogical(test, '&&').flatMap((term) => [
              ...admittedOnlyWithoutDots(term, variable, sourceCode),
              ...empty(term, true),
            ]),
        refuseEmpty,
      ),
    (position, scope) =>
      heldUnchanged(variable, Math.min(position, node.range[0]), scope, sink, node, sourceCode),
    sourceCode,
  );
}

/**
 * True when a test `isGuard` accepts runs before `sink` on every path to it:
 * an `if` that exits when the test holds (`negated`), an `if` or `?:` around
 * the sink whose test passed, read through `!` and `const` booleans. The
 * caller checks that the tested values are not written after the test.
 */
export function isGuardedBefore(
  sink: TSESTree.Node,
  isGuard: (test: TSESTree.Expression, negated: boolean) => boolean,
  sourceCode: SourceCode,
): boolean {
  return guardedBefore(sink, isGuard, () => true, sourceCode);
}
