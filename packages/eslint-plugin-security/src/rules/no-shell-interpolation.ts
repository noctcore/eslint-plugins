import { posix, win32 } from 'node:path';

import {
  AST_NODE_TYPES,
  findVariable,
  isFunctionNode,
  unwrapTypeWrappers,
  type TSESLint,
  type TSESTree,
} from '@noctcore/eslint-utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { type GuardContext, isProvenSafeValue, peelStringWrappers, SHELL_UNSAFE } from '../guards';
import { literalCallerTexts } from '../literal-callers';
import { MAX_PIECES } from '../piece-budget';
import { classifyShellParts, commandName, type ShellPart } from '../shell-words';
import { closesRuntimeKey, withMayShadow } from '../utils';
import { fieldLiteralTexts } from '../validated-dto';
import {
  callArguments,
  conventionalCallee,
  flowSteps,
  importedBinding,
  localFunction,
  mayAddThen,
  stringPieces,
} from '../value-flow';

const RULE_NAME = 'no-shell-interpolation';

export interface NoShellInterpolationOptions {
  readonly extraCallees?: readonly string[];
  /** Treat values read from `process.env` with a fixed key as the operator's, not the requester's. */
  readonly trustEnvironment?: boolean;
}

type RuleOptions = [NoShellInterpolationOptions];
type MessageIds = 'shellInterpolation';

/*
 * Command-injection precision. A dynamically-built command string flowing into a
 * shell runner is the classic injection sink: `exec(`git checkout ${branch}`)`
 * lets a crafted `branch` run arbitrary commands. The fix is to pass the program
 * and its arguments separately (`execFile('git', ['checkout', branch])`), where
 * the OS never re-parses a shell string.
 *
 * PRECISION IS THE POINT — this rule fires ONLY on the genuinely dangerous shape:
 *  - `exec` / `execSync` (always shell): first arg is a template literal with
 *    expressions, or a `+` concatenation with a dynamic part, at the call or
 *    in the binding it names (see {@link commandBuilds}).
 *  - `spawn` / `spawnSync` / `execFile` / `execFileSync`: same dynamic first arg,
 *    but ONLY when an options object literal passes a `shell` value other than
 *    `false` (`true`, a shell path, or a runtime value such as
 *    `process.platform === 'win32'`, which is a shell on some machines). With
 *    a shell, Node joins the args array into the command, so its elements are
 *    read as command text too. Without a shell option, a program that is
 *    itself a shell told to run a command (`spawn('sh', ['-c', cmd])`,
 *    `cmd /c`, `powershell -Command`) has that command checked like `exec`.
 *    The other array-args, no-shell forms are safe and left entirely alone.
 *  - A binding made with `promisify(exec)` (or `util.promisify(cp.exec)`) is
 *    followed through scope and checked like the runner it wraps.
 *  - A local function that hands its parameter to one of these as the
 *    command (`const sh = (cmd) => execSync(cmd)`) is a runner too.
 *  - A runtime part the function already proved harmless is accepted (see
 *    `../guards`): checked before the call against an allowlist of literals
 *    or a shell-inert anchored regex, the output of a schema with such a
 *    pattern, an in-file `const` literal, or a value read from `process.env`.
 * `exec` called as a member on a non-`child_process` object (notably
 * `regex.exec(...)`) is excluded so RegExp usage never false-positives. There is
 * no autofix — the safe rewrite changes the call shape.
 */
const ALWAYS_SHELL: ReadonlySet<string> = new Set(['exec', 'execSync']);
const CONDITIONAL_SHELL: ReadonlySet<string> = new Set([
  'spawn',
  'spawnSync',
  'execFile',
  'execFileSync',
]);
/** Object names that identify a `child_process` import for the `exec` member form. */
const CHILD_PROCESS_OBJECT = /^(cp|childprocess|child_process)$/i;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    extraCallees: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Extra callee names to treat as always-shell command runners, checked like `exec`.',
    },
    trustEnvironment: {
      type: 'boolean',
      description:
        'Leave values read from `process.env` with a fixed key alone, as set by the operator. Off by default: in CI, variables such as `GITHUB_HEAD_REF` hold text an outsider chose.',
    },
  },
};

interface CalleeInfo {
  readonly name: string;
  readonly isMember: boolean;
  readonly objectName: string | undefined;
}

/**
 * {@link getCalleeInfo} with imports read under their usual names:
 * `run` for `import { exec as run }` is `exec`, `shell.exec` for
 * `const shell = require('child_process')` is `child_process.exec`.
 */
function resolvedCalleeInfo(
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): CalleeInfo | null {
  const text = conventionalCallee(callee, sourceCode);
  if (text === null) {
    return getCalleeInfo(callee, sourceCode);
  }
  const parts = text.split('.');
  const name = parts.at(-1) as string;
  return parts.length === 1
    ? { name, isMember: false, objectName: undefined }
    : { name, isMember: true, objectName: parts.length === 2 ? parts[0] : undefined };
}

/** `require('child_process')` or `require('node:child_process')` on the global `require`. */
function isChildProcessRequire(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const call = unwrapTypeWrappers(node);
  const [module] = call.type === AST_NODE_TYPES.CallExpression ? call.arguments : [];
  return (
    call.type === AST_NODE_TYPES.CallExpression &&
    isGlobalName(call.callee, 'require', sourceCode, false) &&
    call.arguments.length === 1 &&
    module?.type === AST_NODE_TYPES.Literal &&
    typeof module.value === 'string' &&
    /^(?:node:)?child_process$/u.test(module.value)
  );
}

/** The callee as written. A member of `require('child_process')` reads as one of `child_process`. */
function getCalleeInfo(callee: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): CalleeInfo | null {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return { name: callee.name, isMember: false, objectName: undefined };
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    let objectName = callee.object.type === AST_NODE_TYPES.Identifier ? callee.object.name : undefined;
    if (objectName === undefined && isChildProcessRequire(callee.object, sourceCode)) {
      objectName = 'child_process';
    }
    return { name: callee.property.name, isMember: true, objectName };
  }
  return null;
}

/** True when a `+` tree contains at least one non-literal (dynamic) operand. */
function concatHasDynamicPart(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return concatHasDynamicPart(node.left) || concatHasDynamicPart(node.right);
  }
  return node.type !== AST_NODE_TYPES.Literal;
}

/** How deep `const` string bindings and `await` peels are followed when the command is read. */
const MAX_CONST_DEPTH = 8;

/**
 * The command with type wrappers peeled, and `await` peeled only when this
 * file cannot add `then` to a prototype. An `await` that stays is not the
 * literal that was written.
 */
function commandRoot(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): TSESTree.Node {
  let current = node;
  for (let depth = 0; depth < MAX_CONST_DEPTH; depth += 1) {
    if (
      current.type === AST_NODE_TYPES.TSAsExpression ||
      current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.type === AST_NODE_TYPES.TSNonNullExpression ||
      current.type === AST_NODE_TYPES.TSTypeAssertion
    ) {
      current = current.expression;
      continue;
    }
    if (current.type === AST_NODE_TYPES.AwaitExpression) {
      if (mayAddThen(sourceCode)) {
        return current;
      }
      current = current.argument;
      continue;
    }
    return current;
  }
  return current;
}

/** True when `node` builds a command string from dynamic parts at this call site. */
function isDynamicCommandString(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  const root = commandRoot(node, sourceCode);
  // `await 'ls'` is not the literal when a `then` on a prototype can run.
  if (root.type === AST_NODE_TYPES.AwaitExpression) {
    return true;
  }
  // `'git log '.concat(x)` and `['git log ', x].join('')` build it by method,
  // and so does `quote(['git', 'log', x])` from shell-quote.
  const pieces = stringPieces(root, sourceCode) ?? quotedWords(root, sourceCode);
  if (pieces !== null) {
    return pieces.some(
      (piece) =>
        typeof piece !== 'string' &&
        piece.type !== AST_NODE_TYPES.Literal &&
        !(piece.type === AST_NODE_TYPES.TemplateLiteral && piece.expressions.length === 0),
    );
  }
  if (root.type === AST_NODE_TYPES.TemplateLiteral) {
    return root.expressions.length > 0;
  }
  if (root.type === AST_NODE_TYPES.BinaryExpression && root.operator === '+') {
    return concatHasDynamicPart(root);
  }
  return false;
}

const SHELL_QUOTE = /^shell-quote$/u;
const PATH_MODULE = /^(?:node:)?path$/u;
const CHILD_PROCESS_MODULE = /^(?:node:)?child_process$/u;

/** True when every use of a module binding reads one of its members by a fixed name. */
function onlyMembersRead(identifier: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const variable = findVariable(sourceCode.getScope(identifier), identifier);
  return (
    variable !== null &&
    variable.references.every((reference) => {
      const member = reference.identifier.parent;
      return (
        reference.init === true ||
        (member?.type === AST_NODE_TYPES.MemberExpression &&
          member.object === reference.identifier &&
          !member.computed &&
          !isWriteTarget(member))
      );
    })
  );
}

/** True when `identifier` is bound to one of `imported` of a module by an import or a `require`. */
function isModuleBinding(
  identifier: TSESTree.Node,
  module: RegExp,
  imported: readonly string[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): identifier is TSESTree.Identifier {
  if (identifier.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const binding = importedBinding(identifier, sourceCode);
  return binding !== null && module.test(binding.module) && imported.includes(binding.imported);
}

/**
 * True when `callee` is one of the functions `names` of a module, bound by an
 * import or a `require`: by name, or as a member of the module when the
 * module binding is only used to read its members.
 */
function isModuleFunction(
  callee: TSESTree.Node,
  module: RegExp,
  names: readonly string[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  return callee.type === AST_NODE_TYPES.MemberExpression
    ? !callee.optional &&
        !callee.computed &&
        names.includes(memberKey(callee) ?? '') &&
        isModuleBinding(callee.object, module, ['*', 'default'], sourceCode) &&
        onlyMembersRead(callee.object, sourceCode)
    : isModuleBinding(callee, module, names, sourceCode);
}

/**
 * The words of `quote([a, b])` from the `shell-quote` package (see
 * {@link isModuleFunction}): an inline array with no spread or hole. Null for anything else.
 */
function quotedWords(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): TSESTree.Expression[] | null {
  if (node.type !== AST_NODE_TYPES.CallExpression || node.optional || node.arguments.length !== 1) {
    return null;
  }
  const list = unwrapTypeWrappers(node.arguments[0] as TSESTree.Node);
  if (!isModuleFunction(node.callee, SHELL_QUOTE, ['quote'], sourceCode) || list.type !== AST_NODE_TYPES.ArrayExpression) {
    return null;
  }
  const words: TSESTree.Expression[] = [];
  for (const element of list.elements) {
    if (element === null || element.type === AST_NODE_TYPES.SpreadElement) {
      return null;
    }
    words.push(element);
  }
  return words;
}

/**
 * The static text and runtime values of a command string, in order. An
 * in-file `const` bound to a string literal (or to a template or `+` of such
 * parts) is read as the text it holds, so `const P = 'sudo'` or
 * `const SEP = ';'` changes where the next value lands. Wrappers that keep
 * the text (`String(x)`, `as`, `satisfies`, `!`) are read through.
 *
 * `quote([a, b])` from `shell-quote` is read as its words with a space
 * between them, as if they were not quoted: the quoting is not counted as a
 * proof (it leaves a leading `-` alone, and `cmd.exe` does not read it), but
 * a word whose parts are proven without it stays proven with it.
 *
 * Text next to text comes back as one string. A `const` whose parts would take
 * the command past {@link MAX_PIECES} or {@link MAX_HELD_TEXT} stays the one
 * runtime value its name is, so it reports unless it is proven itself.
 *
 * With `elide`, for a caller that asks what one word is (see {@link staticWord}),
 * fixed text is never turned into a runtime value: long text loses its middle.
 */
function commandSegments(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  from = 0,
  elide = false,
): (string | TSESTree.Node)[] {
  const segments: (string | TSESTree.Node)[] = [];
  let heldText = 0;
  let values = 0;
  const add = (segment: string | TSESTree.Node): void => {
    const last = segments.at(-1);
    if (typeof segment === 'string' && typeof last === 'string') {
      const text = last + segment;
      segments[segments.length - 1] =
        elide && text.length > MAX_HELD_TEXT ? text.slice(0, MAX_HELD_TEXT / 2) + text.slice(-MAX_HELD_TEXT / 2) : text;
    } else {
      segments.push(segment);
      values += typeof segment === 'string' ? 0 : 1;
    }
  };
  const collect = (raw: TSESTree.Node, depth: number): void => {
    const part = peelStringWrappers(raw, sourceCode);
    const pieces = stringPieces(part, sourceCode);
    const words = pieces === null ? quotedWords(part, sourceCode) : null;
    if (words !== null) {
      words.forEach((word, index) => {
        if (index > 0) {
          add(' ');
        }
        collect(word, depth + 1);
      });
    } else if (pieces !== null) {
      for (const piece of pieces) {
        if (typeof piece === 'string') {
          add(piece);
        } else {
          collect(piece, depth);
        }
      }
    } else if (part.type === AST_NODE_TYPES.TemplateLiteral) {
      part.quasis.forEach((quasi, index) => {
        add(quasi.value.cooked ?? '');
        const expression = part.expressions[index];
        if (expression !== undefined) {
          collect(expression, depth + 1);
        }
      });
    } else if (part.type === AST_NODE_TYPES.BinaryExpression && part.operator === '+') {
      collect(part.left, depth);
      collect(part.right, depth);
    } else if (part.type === AST_NODE_TYPES.Literal) {
      add(String(part.value));
    } else {
      const init = depth < MAX_CONST_DEPTH ? constStringInit(part, sourceCode) : null;
      const held = init === null ? null : heldSegments(init, sourceCode, depth + 1, elide);
      const text = held === null ? 0 : textLength(held);
      // One long constant is read whole: only text that adds up is cut.
      const tooLong = !elide && heldText > 0 && heldText + text > MAX_HELD_TEXT;
      if (held === null || tooLong || values + valueCount(held) > MAX_PIECES) {
        add(part);
      } else {
        heldText += text;
        held.forEach(add);
      }
    }
  };
  collect(node, from);
  return segments;
}

/** The most text read from `const` names in one command: about the longest command line Windows accepts. */
const MAX_HELD_TEXT = 32_768;

function textLength(segments: Segments): number {
  return segments.reduce((total, segment) => total + (typeof segment === 'string' ? segment.length : 0), 0);
}

function valueCount(segments: Segments): number {
  return segments.reduce((total, segment) => total + (typeof segment === 'string' ? 0 : 1), 0);
}

const HELD_SEGMENTS = new WeakMap<TSESTree.Node, Map<string, Segments>>();

/**
 * {@link commandSegments} of a `const` initializer read `depth` moves deep.
 * Kept per depth, because a command that repeats a name reads it every time.
 */
function heldSegments(
  init: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth: number,
  elide: boolean,
): Segments {
  const known = HELD_SEGMENTS.get(init) ?? new Map<string, Segments>();
  HELD_SEGMENTS.set(init, known);
  const key = `${String(depth)}:${String(elide)}`;
  let segments = known.get(key);
  if (segments === undefined) {
    segments = commandSegments(init, sourceCode, depth, elide);
    known.set(key, segments);
  }
  return segments;
}

/**
 * For an identifier bound once by an in-file `const` to a string literal, a
 * template, a `+` or a string built by method (whose own parts are read the
 * same way), that initializer; else null.
 */
function constStringInit(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | null {
  const inner = unwrapTypeWrappers(node);
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = findVariable(sourceCode.getScope(inner), inner);
  const def = variable?.defs[0];
  if (
    variable?.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.Identifier ||
    def.node.init === null ||
    // A `with` object may hold another value under the name.
    withMayShadow(inner, variable)
  ) {
    return null;
  }
  const init = peelStringWrappers(def.node.init, sourceCode);
  const textual =
    (init.type === AST_NODE_TYPES.Literal && typeof init.value === 'string') ||
    init.type === AST_NODE_TYPES.TemplateLiteral ||
    (init.type === AST_NODE_TYPES.BinaryExpression && init.operator === '+') ||
    init.type === AST_NODE_TYPES.Identifier ||
    stringPieces(init, sourceCode) !== null;
  return textual ? init : null;
}

/**
 * The guard contexts a runtime part must be proven in, from where it lands in
 * the command. A value glued after another value may start the word (when
 * that one is empty) or follow a `/` it ends with, so it needs both.
 */
function partContexts(part: ShellPart): GuardContext[] {
  if (part.commandWord) {
    return ['command'];
  }
  if (part.afterSlash) {
    return ['shell-path'];
  }
  if (part.afterValue) {
    return ['shell', 'shell-path'];
  }
  return [part.midWord ? 'shell-word' : 'shell'];
}

/**
 * The `x` of `x.replaceAll("'", "''")` (or `replace`) when the search text is
 * a literal holding a character of {@link SHELL_UNSAFE}: a regex that proves
 * `x` admits none of them, so the call then finds nothing and gives `x` back.
 */
function escapedValue(part: TSESTree.Node): TSESTree.Node | null {
  const member = part.type === AST_NODE_TYPES.CallExpression ? part.callee : null;
  const search = part.type === AST_NODE_TYPES.CallExpression ? part.arguments[0] : undefined;
  return member?.type === AST_NODE_TYPES.MemberExpression &&
    ['replace', 'replaceAll'].includes(memberKey(member) ?? '') &&
    search?.type === AST_NODE_TYPES.Literal &&
    typeof search.value === 'string' &&
    [...search.value].some((char) => SHELL_UNSAFE.includes(char))
    ? member.object
    : null;
}

/**
 * A PowerShell cmdlet up to the opening quote of a parameter's value
 * (`Get-Service -Name '`), which it binds even when the text starts with `-`.
 * A native program reads that as an option, and so may one that a cmdlet of
 * another verb starts (`Start-Process git -ArgumentList '-x'`).
 */
const CMDLET_VALUE = /^\(?(?:Get|Test|Stop|Restart)-[A-Z][A-Za-z]*(?: -[A-Za-z]+(?: \w+)?)* -[A-Za-z]+ '$/u;

/** True when the first value of a PowerShell command is the start of such a quoted text. */
function opensCmdletValue([before, value, after]: Segments): boolean {
  const quoted = typeof before === 'string' && CMDLET_VALUE.test(before) && typeof value !== 'string';
  return quoted && typeof after === 'string' && after.startsWith("'");
}

/** True when some part of a command is a runtime value. */
function hasRuntime(segments: readonly (string | TSESTree.Node)[]): boolean {
  return segments.some((segment) => typeof segment !== 'string');
}

/** The most readings of one command tried (see {@link commandReadings}). */
const MAX_READINGS = 64;

type Segments = readonly (string | TSESTree.Node)[];

/** The text of an expression with no runtime part, whole; else null. */
function fixedCommandText(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): string | null {
  const segments = commandSegments(node, sourceCode);
  return hasRuntime(segments) ? null : segments.join('');
}

/**
 * The texts a value can hold when it is proven by literals alone (an
 * allowlist, a compared string, a constant), else null.
 */
function literalTexts(
  node: TSESTree.Node,
  sink: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string[] | null {
  const texts = new Set<string>();
  const proven = isProvenSafeValue(node, sink, 'command', sourceCode, {
    onLiteral: (text) => texts.add(text),
  });
  return proven && texts.size > 0 ? [...texts] : null;
}

/**
 * The texts `path.join(...)` gives when every argument is fixed text (a
 * literal or an in-file `const` string), as POSIX joins them and as Windows
 * does. `path` must be the `path` or `node:path` module, bound by an import or
 * a `require` and used only to read its members (`join` imported by name
 * counts too). The call is also read through exact moves (`const dir =
 * path.join(...)`). Null for anything else: a runtime argument, a spread,
 * another `join`.
 */
function fixedPathJoinTexts(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): string[] | null {
  for (const step of flowSteps(node, node, sourceCode)) {
    const texts = pathJoinTexts(step.node, sourceCode);
    if (texts !== null) {
      return texts;
    }
  }
  return null;
}

/** {@link fixedPathJoinTexts} for the call itself. */
function pathJoinTexts(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): string[] | null {
  const call = unwrapTypeWrappers(node);
  if (
    call.type !== AST_NODE_TYPES.CallExpression ||
    call.optional ||
    !isModuleFunction(call.callee, PATH_MODULE, ['join'], sourceCode)
  ) {
    return null;
  }
  const words: string[] = [];
  for (const argument of call.arguments) {
    // The whole text is needed here: a part left out may hold a separator or a wrapper.
    const text = argument.type === AST_NODE_TYPES.SpreadElement ? null : fixedCommandText(argument, sourceCode);
    if (text === null) {
      return null;
    }
    words.push(text);
  }
  return [...new Set([posix.join(...words), win32.join(...words)])];
}

/**
 * Every way the command can read. A value proven by literals is read as each
 * text it can hold (`A${e}1` with `e === '='` is an assignment, `${p}` with
 * `p` in `['sudo', 'ls']` may be a wrapper), and so are a `path.join` of fixed
 * text (see {@link fixedPathJoinTexts}), a request DTO field restricted to
 * literals (see {@link fieldLiteralTexts}) and a parameter every caller hands
 * fixed text (see {@link literalCallerTexts}); every reading must hold. A value
 * proven some other way that a program name needs (a value from `process.env`
 * under `trustEnvironment`), or one with more texts than {@link MAX_READINGS}
 * allows, is opaque: its text is not known. So is each value in `before`, the
 * text a binding held before this command was added to it.
 */
function commandReadings(
  segments: Segments,
  sink: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  trustEnvironment: boolean,
  before: ReadonlySet<TSESTree.Node> = new Set(),
): { readonly segments: Segments; readonly opaque: ReadonlySet<TSESTree.Node> }[] {
  const opaque = new Set<TSESTree.Node>(before);
  // A command that repeats a name holds the same part many times: each part is judged once.
  const textsOf = new Map<TSESTree.Node, readonly string[] | null>();
  for (const segment of segments) {
    if (typeof segment === 'string' || textsOf.has(segment)) {
      continue;
    }
    const texts = before.has(segment)
      ? null
      : (fixedPathJoinTexts(segment, sourceCode) ??
        fieldLiteralTexts(segment, sourceCode) ??
        literalTexts(segment, sink, sourceCode) ??
        literalCallerTexts(segment, sourceCode, (node) => fixedCommandText(node, sourceCode), MAX_READINGS));
    textsOf.set(segment, texts);
    if (
      texts === null &&
      !before.has(segment) &&
      isProvenSafeValue(segment, sink, 'command', sourceCode, { trustEnvironment })
    ) {
      opaque.add(segment);
    }
  }
  const choices = segments.map((segment) => (typeof segment === 'string' ? null : (textsOf.get(segment) ?? null)));
  const count = choices.reduce((total, texts) => total * (texts?.length ?? 1), 1);
  if (count > MAX_READINGS) {
    segments.forEach((segment, index) => {
      if (typeof segment !== 'string' && choices[index] !== null) {
        opaque.add(segment);
      }
    });
    return [{ segments, opaque }];
  }
  let readings: (string | TSESTree.Node)[][] = [[]];
  segments.forEach((segment, index) => {
    const texts = choices[index];
    if (texts === null || texts === undefined) {
      readings.forEach((reading) => reading.push(segment));
    } else if (texts.length === 1) {
      readings.forEach((reading) => reading.push(...texts));
    } else {
      readings = readings.flatMap((reading) => texts.map((text) => [...reading, text]));
    }
  });
  return readings.map((reading) => ({ segments: reading, opaque }));
}

/**
 * True when a `shell` option value may enable a shell. Only a value that is
 * statically off (`false`, `null`, `undefined`, `''`) is safe; anything decided
 * at run time can be a shell on some machine.
 */
function isShellEnabled(node: TSESTree.Node): boolean {
  const value = unwrapTypeWrappers(node);
  if (value.type === AST_NODE_TYPES.Identifier) {
    return value.name !== 'undefined';
  }
  if (value.type !== AST_NODE_TYPES.Literal) {
    return true;
  }
  return value.value !== false && value.value !== null && value.value !== '';
}

/** True when any argument is an options object requesting a shell. */
function argsRequestShell(args: readonly TSESTree.Node[]): boolean {
  return args.some(
    (arg) =>
      arg.type === AST_NODE_TYPES.ObjectExpression &&
      arg.properties.some(
        (prop) =>
          prop.type === AST_NODE_TYPES.Property &&
          !prop.computed &&
          ((prop.key.type === AST_NODE_TYPES.Identifier && prop.key.name === 'shell') ||
            (prop.key.type === AST_NODE_TYPES.Literal && prop.key.value === 'shell')) &&
          isShellEnabled(prop.value),
      ),
  );
}

/**
 * True when {@link argsRequestShell} can see every option of the call: what
 * follows the args array is a callback written here or an object literal with
 * plain keys. Options from anywhere else (a binding, a spread, a call) may
 * hold `shell`.
 */
function optionsAreInline(args: readonly TSESTree.Node[]): boolean {
  return args
    .slice(2)
    .every(
      (arg) =>
        isFunctionNode(arg) ||
        (arg.type === AST_NODE_TYPES.ObjectExpression &&
          arg.properties.every((prop) => prop.type === AST_NODE_TYPES.Property && !prop.computed)),
    );
}

/**
 * The args array of `spawn` / `execFile` with a shell, as command text: Node
 * joins `[file, ...args]` with spaces into the string the shell reads. Each
 * element of an inline array is read in place; any other args value (a
 * binding, a call) or a spread element is one runtime value. Null when the
 * call passes no args array.
 */
function shellArgSegments(
  args: readonly TSESTree.CallExpressionArgument[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): { readonly node: TSESTree.Node; readonly segments: (string | TSESTree.Node)[] } | null {
  const list = args[1];
  if (list === undefined || list.type === AST_NODE_TYPES.SpreadElement) {
    return list === undefined ? null : { node: list, segments: [' ', list.argument] };
  }
  const value = unwrapTypeWrappers(list);
  if (
    value.type === AST_NODE_TYPES.ObjectExpression ||
    (value.type === AST_NODE_TYPES.Literal && value.value === null) ||
    (value.type === AST_NODE_TYPES.Identifier && value.name === 'undefined')
  ) {
    return null;
  }
  if (value.type !== AST_NODE_TYPES.ArrayExpression) {
    return { node: list, segments: [' ', value] };
  }
  const segments: (string | TSESTree.Node)[] = [];
  for (const element of value.elements) {
    segments.push(' ');
    if (element?.type === AST_NODE_TYPES.SpreadElement) {
      segments.push(element.argument);
    } else if (element !== null) {
      for (const segment of commandSegments(element, sourceCode)) {
        segments.push(segment);
      }
    }
  }
  return { node: list, segments };
}

/** POSIX shells that run the text after `-c` as a command. */
const POSIX_SHELLS: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'mksh',
  'ash',
  'fish',
]);
/** Programs whose args are read for a command: the shells, and `env`, which can start one. */
const SHELL_PROGRAMS: ReadonlySet<string> = new Set(['env', 'cmd', 'powershell', 'pwsh', ...POSIX_SHELLS]);
/** Shell options that take the next word as their value (`-o pipefail`). */
const VALUED_SHELL_OPTIONS = /^[-+][a-zA-Z]*[oO]$/u;

/**
 * The static text of a string literal, a template without values or a `const`
 * holding one; else null. Text past {@link MAX_HELD_TEXT} loses its middle: the
 * start still tells an option or an assignment, the end a program's name.
 */
function staticWord(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null {
  const segments = commandSegments(node, sourceCode, 0, true);
  return hasRuntime(segments) ? null : segments.join('');
}

/** `env` options that take no value. */
const ENV_FLAGS: ReadonlySet<string> = new Set(['-', '-i', '--ignore-environment', '-0', '--null', '--']);

/** Long shell options that take the next word as their value (`--rcfile x`). */
const VALUED_LONG_SHELL_OPTIONS: ReadonlySet<string> = new Set(['--rcfile', '--init-file']);

/** The identifier a member chain starts at (`holder` in `holder.args`), else null. */
function chainRoot(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = unwrapTypeWrappers(node);
  while (current.type === AST_NODE_TYPES.MemberExpression || current.type === AST_NODE_TYPES.ChainExpression) {
    current = unwrapTypeWrappers(current.type === AST_NODE_TYPES.MemberExpression ? current.object : current.expression);
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

/** Array methods that read an array without changing it. */
const ARRAY_READ_METHODS: ReadonlySet<string> = new Set(['includes', 'indexOf', 'lastIndexOf', 'join', 'at']);
/** Array methods that add values to an array in place. */
const ARRAY_ADD_METHODS: ReadonlySet<string> = new Set(['push', 'unshift', 'splice']);

/**
 * True for an unshadowed global name read here (`console`, `JSON`, `String`).
 * With `proof`, for a global a proof relies on, also no `with` object may
 * hide it; finding a sink (`require('child_process')`) leaves `proof` off, so
 * a `with` does not hide the call.
 */
function isGlobalName(
  node: TSESTree.Node,
  name: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
  proof = true,
): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier || node.name !== name) {
    return false;
  }
  const variable = findVariable(sourceCode.getScope(node), node);
  return (variable === null || variable.defs.length === 0) && !(proof && withMayShadow(node, variable));
}

const consoleChecked = new WeakMap<object, boolean>();

/** Names that hold the global object, run text as code or load a module by a runtime name. */
const GLOBAL_REACH: readonly string[] = ['globalThis', 'global', 'window', 'self', 'eval', 'Function', 'createRequire'];

/** True for a `this` that can be the global object: outside every function, or in a plain function. */
function isLooseThis(node: TSESTree.Node): boolean {
  for (let current: TSESTree.Node | null | undefined = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.PropertyDefinition ||
      current.type === AST_NODE_TYPES.AccessorProperty ||
      current.type === AST_NODE_TYPES.StaticBlock
    ) {
      return false;
    }
    if (current.type === AST_NODE_TYPES.FunctionDeclaration) {
      return true;
    }
    if (current.type === AST_NODE_TYPES.FunctionExpression) {
      const owner = current.parent;
      // A method of a class or an object literal is called on that object.
      return !(
        owner.type === AST_NODE_TYPES.MethodDefinition ||
        (owner.type === AST_NODE_TYPES.Property && (owner.method || owner.kind !== 'init'))
      );
    }
  }
  return true;
}

/** True when a string or template piece is only printed: an argument of a call on `console`, whole or joined with `+` or a template. */
function isPrintedText(node: TSESTree.Node, called: ReadonlySet<number>): boolean {
  if (node.type === AST_NODE_TYPES.TemplateLiteral && node.parent.type === AST_NODE_TYPES.TaggedTemplateExpression) {
    return false;
  }
  let current: TSESTree.Node = node;
  for (
    let parent: TSESTree.Node | null | undefined = current.parent;
    parent != null;
    current = parent, parent = parent.parent
  ) {
    if (parent.type === AST_NODE_TYPES.TemplateLiteral) {
      if (parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression) {
        return false;
      }
    } else if (parent.type === AST_NODE_TYPES.CallExpression) {
      const callee = parent.callee;
      return (
        parent.arguments.includes(current as TSESTree.CallExpressionArgument) &&
        callee.type === AST_NODE_TYPES.MemberExpression &&
        callee.object.type === AST_NODE_TYPES.Identifier &&
        called.has(callee.object.range[0])
      );
    } else if (!(parent.type === AST_NODE_TYPES.BinaryExpression && parent.operator === '+')) {
      return false;
    }
  }
  return false;
}

/**
 * True when the file may change what a `console` method does:
 *
 *  - `console` is used other than to call one of its methods (`console.log =
 *    f`, `Object.assign(console, ...)`, `const c = console`);
 *  - it is named some other way: as a member or a key (`globalThis.console`,
 *    `const { console: c } = globalThis`), or in a string or template that is
 *    not just printed by a `console` call (`Reflect.set(globalThis,
 *    'console', ...)`, `require('node:console')`);
 *  - the file can reach it without naming it, so a name built from split
 *    text would do (`globalThis['con' + 'sole']`, see {@link reachesGlobals}).
 */
function consoleMayChange(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const known = consoleChecked.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const references = globalReferences('console', sourceCode);
  const calledOnly = references.every((reference) => {
    const member = reference.identifier.parent;
    return (
      member?.type === AST_NODE_TYPES.MemberExpression &&
      member.object === reference.identifier &&
      member.parent?.type === AST_NODE_TYPES.CallExpression &&
      member.parent.callee === member
    );
  });
  const called = new Set(references.map((reference) => reference.identifier.range[0]));
  const named = sourceCode.ast.tokens.some((token) => {
    if (token.type === 'Identifier') {
      return token.value === 'console' && !called.has(token.range[0]);
    }
    if (token.type === 'String' || token.type === 'Template') {
      const node = token.value.includes('console') ? sourceCode.getNodeByRangeIndex(token.range[0]) : null;
      return node !== null && !isPrintedText(node, called);
    }
    return false;
  });
  const result = !calledOnly || named || reachesGlobals(sourceCode);
  consoleChecked.set(sourceCode.ast, result);
  return result;
}

/** The uses of a global name the file does not declare. */
function globalReferences(name: string, sourceCode: Readonly<TSESLint.SourceCode>): TSESLint.Scope.Reference[] {
  const globalScope = sourceCode.scopeManager?.globalScope;
  return [
    ...(globalScope?.through ?? []).filter((reference) => reference.identifier.name === name),
    ...(globalScope?.set.get(name)?.references ?? []),
  ];
}

/** Members a class, an object literal or a type declares by a key, which reads nothing. */
const DECLARED_MEMBERS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.MethodDefinition,
  AST_NODE_TYPES.PropertyDefinition,
  AST_NODE_TYPES.AccessorProperty,
  AST_NODE_TYPES.TSAbstractMethodDefinition,
  AST_NODE_TYPES.TSAbstractPropertyDefinition,
  AST_NODE_TYPES.TSAbstractAccessorProperty,
  AST_NODE_TYPES.TSPropertySignature,
  AST_NODE_TYPES.TSMethodSignature,
]);

/**
 * True when a `constructor` name or string reads that member of a value:
 * anywhere but as the key a class member, an object literal entry or a type
 * declares (`constructor() {}`, `{ constructor: x }`). A member read
 * (`value.constructor`, `value['constructor']`), a destructuring key
 * (`const { constructor: C } = value`), an argument
 * (`Reflect.get(value, 'constructor')`) and a bare name read through `with`
 * all count.
 */
function readsConstructor(key: TSESTree.Node | null): boolean {
  const parent = key?.parent;
  if (key == null || parent === undefined) {
    return true;
  }
  if (parent.type === AST_NODE_TYPES.Property && parent.key === key) {
    return parent.parent.type !== AST_NODE_TYPES.ObjectExpression;
  }
  if (parent.type === AST_NODE_TYPES.TSQualifiedName) {
    return false;
  }
  return !(DECLARED_MEMBERS.has(parent.type) && 'key' in parent && parent.key === key);
}

const reachChecked = new WeakMap<object, boolean>();

/**
 * True when the file can reach a global without naming it, so a name built
 * from split text would do: it names the global object (`globalThis`,
 * `global`, `window`, `self`, a `this` outside every function or in a plain
 * function, the `constructor` member of any value), runs text as code
 * (`eval`, `Function`), or loads a module by a name that is not a string
 * literal (`require(name)`, `import(name)`, `createRequire`, `module` used
 * for anything but `module.exports`).
 */
function reachesGlobals(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const known = reachChecked.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const result =
    GLOBAL_REACH.some((name) => globalReferences(name, sourceCode).length > 0) ||
    globalReferences('require', sourceCode).some((reference) => {
      const call = reference.identifier.parent;
      const [module] = call?.type === AST_NODE_TYPES.CallExpression ? call.arguments : [];
      return !(
        call?.type === AST_NODE_TYPES.CallExpression &&
        call.callee === reference.identifier &&
        call.arguments.length === 1 &&
        module?.type === AST_NODE_TYPES.Literal &&
        typeof module.value === 'string'
      );
    }) ||
    globalReferences('module', sourceCode).some((reference) => {
      const member = reference.identifier.parent;
      return !(
        member?.type === AST_NODE_TYPES.MemberExpression &&
        member.object === reference.identifier &&
        memberKey(member) === 'exports'
      );
    }) ||
    sourceCode.ast.tokens.some((token) => {
      if (
        (token.type === 'Identifier' && token.value === 'constructor') ||
        (token.type === 'String' && token.value.slice(1, -1) === 'constructor')
      ) {
        // `value.constructor` and `const { constructor: C } = value` read the
        // global that built the value.
        return readsConstructor(sourceCode.getNodeByRangeIndex(token.range[0]));
      }
      if (token.type === 'Template' && token.value.includes('constructor')) {
        return true;
      }
      if (token.type !== 'Keyword' || (token.value !== 'this' && token.value !== 'import')) {
        return false;
      }
      const node = sourceCode.getNodeByRangeIndex(token.range[0]);
      if (node?.type === AST_NODE_TYPES.ThisExpression) {
        return isLooseThis(node);
      }
      return node?.type === AST_NODE_TYPES.ImportExpression && node.source.type !== AST_NODE_TYPES.Literal;
    });
  reachChecked.set(sourceCode.ast, result);
  return result;
}

const promiseChecked = new WeakMap<object, boolean>();

/** Names that lead from a value to the prototype it shares with every promise. */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(['prototype', '__proto__', 'getPrototypeOf', 'setPrototypeOf']);

/**
 * True when the file leaves the global `Promise` as it is: every use of the
 * name calls one of its members by a fixed name (`Promise.resolve(x)`,
 * `Promise.all(list)`), builds one (`new Promise(...)`) or is a type, and the
 * file cannot reach it some other way (see {@link reachesGlobals}). A write
 * (`Promise.resolve = f`, `Promise.prototype.then = f`), a member handed on
 * (`patch(Promise.prototype)`), an alias (`const P = Promise`), the name as a
 * key (`globalThis.Promise = Fake`) or as text is not that, and neither is a
 * file that names a way to a prototype at all (`prototype`, `__proto__`,
 * `getPrototypeOf`, `setPrototypeOf`): a promise's own prototype holds `then`.
 * A key the file does not spell can be any of these, so a member read by a
 * runtime key (`value[k]`, `value['__pro' + 'to__']`), a destructuring key
 * computed at run time (`const { [k]: p } = value`) and any use of `Reflect`
 * (`Reflect.get(value, k)`) fail the check too.
 */
function promiseUntouched(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const known = promiseChecked.get(sourceCode.ast);
  if (known !== undefined) {
    return known;
  }
  const read = new Set<number>();
  for (const reference of globalReferences('Promise', sourceCode)) {
    const use = reference.identifier.parent;
    // `Promise.resolve(x)`: a member read by a fixed name and called right
    // there. A member read any other way (`Promise.prototype.then = f`,
    // `patch(Promise.resolve)`) may be written or handed on.
    const member =
      use?.type === AST_NODE_TYPES.MemberExpression &&
      use.object === reference.identifier &&
      !use.computed &&
      use.parent.type === AST_NODE_TYPES.CallExpression &&
      use.parent.callee === use;
    const built = use?.type === AST_NODE_TYPES.NewExpression && use.callee === reference.identifier;
    const typed = use?.type === AST_NODE_TYPES.TSTypeReference;
    if (member || built || typed) {
      read.add(reference.identifier.range[0]);
    }
  }
  const result =
    !reachesGlobals(sourceCode) &&
    sourceCode.ast.tokens.every((token) => {
      if (token.type === 'Identifier') {
        return (
          !PROTOTYPE_NAMES.has(token.value) &&
          token.value !== 'Reflect' &&
          (token.value !== 'Promise' || read.has(token.range[0]))
        );
      }
      if (closesRuntimeKey(token, sourceCode)) {
        return false;
      }
      return (
        (token.type !== 'String' && token.type !== 'Template') ||
        !['Promise', 'Reflect', ...PROTOTYPE_NAMES].some((name) => token.value.includes(name))
      );
    });
  promiseChecked.set(sourceCode.ast, result);
  return result;
}

/** The name a member reads: `a.push`, `a['push']`; else null. */
function memberKey(member: TSESTree.MemberExpression): string | null {
  if (!member.computed) {
    return member.property.type === AST_NODE_TYPES.Identifier ? member.property.name : null;
  }
  return member.property.type === AST_NODE_TYPES.Literal && typeof member.property.value === 'string'
    ? member.property.value
    : null;
}

/** True when `node` is written by its parent: assigned, updated, deleted or destructured into. */
function isWriteTarget(node: TSESTree.Node): boolean {
  const parent = node.parent;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.left === node;
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
      return parent.left === node;
    case AST_NODE_TYPES.UpdateExpression:
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
      return true;
    case AST_NODE_TYPES.Property:
      return parent.parent?.type === AST_NODE_TYPES.ObjectPattern;
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === 'delete';
    default:
      return false;
  }
}

/**
 * How a use of an args binding off the runner's path treats the array:
 * `read` when it cannot change it (`.length`, an index read, `includes`,
 * `indexOf`, `join`, `console.log(args)`, `JSON.stringify(args)` with no
 * replacer, a template or `+` use, `String(args)`, a spread into a new array
 * literal), `add` for `push` / `unshift` / `splice` with the values they add,
 * `change` for anything else (a write, an alias, any other call).
 */
function argsUse(
  identifier: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
):
  | { readonly kind: 'read' | 'change' }
  | { readonly kind: 'add'; readonly method: string; readonly values: readonly TSESTree.CallExpressionArgument[] } {
  let node: TSESTree.Node = identifier;
  while (
    node.parent !== undefined &&
    (node.parent.type === AST_NODE_TYPES.TSAsExpression ||
      node.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      node.parent.type === AST_NODE_TYPES.TSTypeAssertion)
  ) {
    node = node.parent;
  }
  const parent = node.parent;
  const read = { kind: 'read' } as const;
  const change = { kind: 'change' } as const;
  if (parent === undefined) {
    return change;
  }
  if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === node) {
    const key = memberKey(parent);
    const call = parent.parent;
    if (call?.type === AST_NODE_TYPES.CallExpression && call.callee === parent) {
      if (key !== null && ARRAY_READ_METHODS.has(key)) {
        return read;
      }
      return key !== null && ARRAY_ADD_METHODS.has(key)
        ? { kind: 'add', method: key, values: key === 'splice' ? call.arguments.slice(2) : call.arguments }
        : change;
    }
    // `.length` or an index read, neither written nor called (a call would get the array as `this`).
    const used = call?.type === AST_NODE_TYPES.ChainExpression ? call : parent;
    const elementRead = key === 'length' || (parent.computed && (key === null || /^\d+$/u.test(key)));
    const outer = used.parent;
    const calledWithThis =
      (outer?.type === AST_NODE_TYPES.CallExpression && outer.callee === used) ||
      (outer?.type === AST_NODE_TYPES.TaggedTemplateExpression && outer.tag === used);
    return elementRead && !isWriteTarget(used) && !calledWithThis ? read : change;
  }
  if (parent.type === AST_NODE_TYPES.TemplateLiteral) {
    // A tag gets the array itself (`` t`${args}` ``), so only a plain template reads it.
    return parent.parent?.type === AST_NODE_TYPES.TaggedTemplateExpression ? change : read;
  }
  if (parent.type === AST_NODE_TYPES.BinaryExpression && parent.operator === '+') {
    return read;
  }
  if (parent.type === AST_NODE_TYPES.SpreadElement && parent.parent?.type === AST_NODE_TYPES.ArrayExpression) {
    return read;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee !== node) {
    const callee = parent.callee;
    if (
      callee.type === AST_NODE_TYPES.MemberExpression &&
      isGlobalName(callee.object, 'console', sourceCode) &&
      !consoleMayChange(sourceCode)
    ) {
      return read;
    }
    const [first, second] = parent.arguments;
    if (
      first === node &&
      callee.type === AST_NODE_TYPES.MemberExpression &&
      isGlobalName(callee.object, 'JSON', sourceCode) &&
      memberKey(callee) === 'stringify' &&
      (second === undefined || (second.type === AST_NODE_TYPES.Literal && second.value === null))
    ) {
      return read;
    }
    if (first === node && parent.arguments.length === 1 && isGlobalName(callee, 'String', sourceCode)) {
      return read;
    }
  }
  return change;
}

/** True when every value is fixed text: no spread, no runtime piece. */
function allFixedWords(
  values: readonly (TSESTree.Node | null)[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  return values.every(
    (value) => value !== null && value.type !== AST_NODE_TYPES.SpreadElement && staticWord(value, sourceCode) !== null,
  );
}

/** An array literal an args list holds, with the elements the runner can see. */
interface HeldArgs {
  /** The literal, or null when the list is known to be there but cannot be read. */
  readonly array: TSESTree.ArrayExpression | null;
  readonly elements: readonly (TSESTree.Node | null)[];
  /** A binding the list passed through may change before the call. */
  readonly changed: boolean;
}

/** A list that is there but cannot be read: the command is whatever it holds. */
const UNREADABLE_ARGS: HeldArgs = { array: null, elements: [], changed: true };

/** The name of a plain property key: `{ args: x }`, `{ 'args': x }`; null when computed. */
function plainKey(property: TSESTree.Property): string | null {
  if (property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
}

/**
 * The lists an object holds under two or more fixed keys (`h.o.args`), read
 * from the literals alone:
 *
 *  - each object on the way is an object literal, written in place or held
 *    in a `const` whose only uses are its declaration and this read: any
 *    other use (a write under it, an alias, a call that gets it) may change
 *    what the path leads to;
 *  - each key is written once in its literal as a plain property, with no
 *    spread, computed key, getter, setter or method beside it that could
 *    stand for it.
 *
 * Where that fails past the first object, the list is unreadable (see
 * {@link UNREADABLE_ARGS}). Null when `node` is not such an object at all, or
 * the path ends in something that is not a list the rule reads.
 */
function argsUnderKeys(
  node: TSESTree.Node,
  keys: readonly string[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth: number,
): HeldArgs[] | null {
  const nested = depth > 0;
  let value = unwrapTypeWrappers(node);
  let changed = false;
  if (value.type === AST_NODE_TYPES.Identifier) {
    const holder = value;
    const variable = findVariable(sourceCode.getScope(holder), holder);
    const def = variable?.defs[0];
    if (
      variable === null ||
      variable.defs.length !== 1 ||
      def?.type !== 'Variable' ||
      def.parent.kind !== 'const' ||
      def.node.id.type !== AST_NODE_TYPES.Identifier ||
      def.node.init === null
    ) {
      return nested ? [UNREADABLE_ARGS] : null;
    }
    changed = variable.references.some((reference) => reference.init !== true && reference.identifier !== holder);
    value = unwrapTypeWrappers(def.node.init);
  }
  const [key, ...rest] = keys;
  if (key === undefined) {
    const held = argsArrays(value, sourceCode, depth + 1);
    return held.length === 0 ? null : held.map((list) => (changed ? { ...list, changed: true } : list));
  }
  if (value.type !== AST_NODE_TYPES.ObjectExpression) {
    return nested ? [UNREADABLE_ARGS] : null;
  }
  const entries: TSESTree.Property[] = [];
  for (const property of value.properties) {
    const name = property.type === AST_NODE_TYPES.Property ? plainKey(property) : null;
    if (property.type !== AST_NODE_TYPES.Property || name === null) {
      return [UNREADABLE_ARGS];
    }
    if (name === key) {
      entries.push(property);
    }
  }
  const [entry] = entries;
  if (entry === undefined) {
    return nested ? [UNREADABLE_ARGS] : null;
  }
  if (entries.length !== 1 || entry.kind !== 'init' || entry.method) {
    return [UNREADABLE_ARGS];
  }
  const held = depth < MAX_CONST_DEPTH ? argsUnderKeys(entry.value, rest, sourceCode, depth + 1) : [UNREADABLE_ARGS];
  return held === null ? null : held.map((list) => (changed ? { ...list, changed: true } : list));
}

/** The fixed keys from the root of a member chain down to `node` (`o`, `args` for `h.o.args`), else null. */
function chainPath(node: TSESTree.Node): string[] | null {
  const path: string[] = [];
  let current = unwrapTypeWrappers(node);
  while (current.type === AST_NODE_TYPES.MemberExpression || current.type === AST_NODE_TYPES.ChainExpression) {
    if (current.type === AST_NODE_TYPES.MemberExpression) {
      const key = memberKey(current);
      if (key === null) {
        return null;
      }
      path.unshift(key);
    }
    current = unwrapTypeWrappers(current.type === AST_NODE_TYPES.MemberExpression ? current.object : current.expression);
  }
  return path;
}

/** True when a binding is a `const` whose initializer is an object literal. */
function holdsObjectLiteral(identifier: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const def = findVariable(sourceCode.getScope(identifier), identifier)?.defs[0];
  return (
    def?.type === 'Variable' &&
    def.parent.kind === 'const' &&
    def.node.init !== null &&
    unwrapTypeWrappers(def.node.init).type === AST_NODE_TYPES.ObjectExpression
  );
}

/**
 * Every array literal an args list can be, or (as in `const args = ['-c',
 * cmd]`) hold, with the elements the runner can see: one, or one for each
 * branch of a `?:`, `||`, `&&` or `??` on the way. `changed` when a binding
 * it passed through may change before the call (`args[1] = x`, `const a =
 * args`, `fill(args)`, see {@link argsUse}): the elements at the call may
 * then differ from the literal. Values added with `push` stand after the
 * elements; values added with `unshift` or `splice` keep the list known only
 * when every element and every added value is fixed text. Any added runtime
 * value is a change. Empty when the list cannot be read.
 */
function argsArrays(
  list: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): HeldArgs[] {
  if (depth > MAX_CONST_DEPTH) {
    return [];
  }
  const steps = flowSteps(list, list, sourceCode, 'taint');
  const onPath = new Set<TSESTree.Node>(steps.map((step) => step.node));
  let changed = false;
  const pushed: TSESTree.Node[] = [];
  let placed = false;
  for (const step of steps) {
    const value = unwrapTypeWrappers(step.node);
    if (value.type === AST_NODE_TYPES.ArrayExpression) {
      if (changed || (pushed.length === 0 && !placed)) {
        return [{ array: value, elements: value.elements, changed }];
      }
      // Fixed text added in place keeps the list known, the added text
      // included. `unshift` and `splice` (which may also remove elements)
      // move the elements, so they keep it known only when all of it is fixed.
      const elements = [...value.elements, ...pushed];
      return placed && !allFixedWords(elements, sourceCode)
        ? [{ array: value, elements: value.elements, changed: true }]
        : [{ array: value, elements, changed: false }];
    }
    if (value.type === AST_NODE_TYPES.ConditionalExpression || value.type === AST_NODE_TYPES.LogicalExpression) {
      // Each branch is a list of its own. Text added in place to the binding
      // that holds them lands in whichever one it is, so nothing stays known.
      const branches =
        value.type === AST_NODE_TYPES.ConditionalExpression ? [value.consequent, value.alternate] : [value.left, value.right];
      const uncertain = changed || pushed.length > 0 || placed;
      return branches
        .flatMap((branch) => argsArrays(branch, sourceCode, depth + 1))
        .map((held) => (uncertain ? { ...held, changed: true } : held));
    }
    const root = chainRoot(step.node);
    const variable = root === null ? null : findVariable(sourceCode.getScope(root), root);
    if (root !== null && variable === null) {
      changed = true;
    }
    // Reads are told apart only for a binding that holds the list itself, not a holder of it.
    const holdsList = root !== null && unwrapTypeWrappers(step.node) === root;
    for (const reference of variable?.references ?? []) {
      const write = reference.writeExpr;
      const onlyThePath =
        reference.identifier === root ||
        (reference.init === true && write !== null && write !== undefined) ||
        (write !== null && write !== undefined && onPath.has(write)) ||
        isRunnerArgs(reference.identifier, sourceCode);
      if (onlyThePath) {
        continue;
      }
      const use = holdsList && !reference.isWrite() ? argsUse(reference.identifier, sourceCode) : { kind: 'change' as const };
      if (use.kind === 'add' && allFixedWords(use.values, sourceCode)) {
        pushed.push(...(use.values as TSESTree.Node[]));
        placed ||= use.method !== 'push';
      } else if (use.kind !== 'read') {
        changed = true;
      }
    }
  }
  // The walk stops at a binding written more than once (`let args = [...]`,
  // then `args = [...]`) or a holder written in place: any array written
  // there is the list as far as the program goes, with unknown elements.
  const last = steps.at(-1)?.node;
  const root = last === undefined ? null : chainRoot(last);
  const variable = root === null ? null : findVariable(sourceCode.getScope(root), root);
  const path = last === undefined ? null : chainPath(last);
  if (root !== null && path !== null && path.length > 1) {
    const under = argsUnderKeys(root, path, sourceCode, 0);
    if (under !== null) {
      return under;
    }
  }
  // A key on the way that is not a fixed name (`h[k].args`, `h[1].args`) can
  // pick any object under a literal the binding holds: the list is unreadable.
  const whole = last === undefined ? null : unwrapTypeWrappers(last);
  const member = whole?.type === AST_NODE_TYPES.ChainExpression ? unwrapTypeWrappers(whole.expression) : whole;
  const deep =
    member?.type === AST_NODE_TYPES.MemberExpression &&
    chainRoot(member.object) !== null &&
    chainRoot(member.object) !== unwrapTypeWrappers(member.object);
  if (root !== null && path === null && deep && holdsObjectLiteral(root, sourceCode)) {
    return [UNREADABLE_ARGS];
  }
  // One key deep, or an object the rule cannot read as literals: the list
  // is looked up under the last key of the chain in the object written to
  // the binding, whatever the keys before it are.
  const key = member?.type === AST_NODE_TYPES.MemberExpression ? memberKey(member) : null;
  const top = last === root ? [] : key === null ? null : [key];
  let found: TSESTree.ArrayExpression | null = null;
  let unknown = false;
  for (const reference of variable?.references ?? []) {
    if (reference.identifier === root || isRunnerArgs(reference.identifier, sourceCode)) {
      continue;
    }
    const write = reference.writeExpr === null || reference.writeExpr === undefined ? null : unwrapTypeWrappers(reference.writeExpr);
    const array = top === null ? null : writtenArray(write, top);
    if (array === null) {
      unknown = true;
      continue;
    }
    found ??= array;
    // Arrays of fixed words written in turn run nothing from the request.
    if (!allFixedWords(array.elements, sourceCode)) {
      unknown = true;
    }
  }
  return found === null || !unknown ? [] : [{ array: found, elements: found.elements, changed: true }];
}

/** The array a write puts in the binding, or under the key in `path` of the object it puts there. */
function writtenArray(write: TSESTree.Node | null, path: readonly string[]): TSESTree.ArrayExpression | null {
  let current = write;
  for (const key of path) {
    if (current?.type !== AST_NODE_TYPES.ObjectExpression) {
      return null;
    }
    const entry: TSESTree.ObjectExpressionProperty | undefined = current.properties.find(
      (property): property is TSESTree.ObjectExpressionProperty =>
        property.type === AST_NODE_TYPES.Property &&
        !property.computed &&
        ((property.key.type === AST_NODE_TYPES.Identifier && property.key.name === key) ||
          (property.key.type === AST_NODE_TYPES.Literal && property.key.value === key)),
    );
    current = entry === undefined ? null : unwrapTypeWrappers(entry.value);
  }
  return current?.type === AST_NODE_TYPES.ArrayExpression ? current : null;
}

/** True when `identifier` is the args list of another runner call, which only reads it. */
function isRunnerArgs(identifier: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const call = identifier.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression || call.arguments[1] !== identifier) {
    return false;
  }
  const info = resolvedCalleeInfo(call.callee, sourceCode);
  return info !== null && CONDITIONAL_SHELL.has(info.name);
}

/**
 * Where `env` (`spawn('/usr/bin/env', ['sh', '-c', cmd])`) names the program
 * it runs, after its variable assignments and the options it knows, else -1.
 */
function envProgramIndex(
  elements: readonly (TSESTree.Node | null)[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): number {
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index];
    if (element === null || element === undefined || element.type === AST_NODE_TYPES.SpreadElement) {
      return -1;
    }
    const word = staticWord(element, sourceCode);
    if (word === null) {
      return -1;
    }
    if (word === '-u' || word === '--unset') {
      index += 1;
    } else if (!ENV_FLAGS.has(word) && !/^[A-Za-z_]\w*=/u.test(word) && !/^--unset=/u.test(word)) {
      // Any other option (`-S` splits its value into words) is not read.
      return /^-/u.test(word) ? -1 : index;
    }
  }
  return -1;
}

/** PowerShell's `-Command`, which may be cut short down to `-c`, with `-` or `/`. */
const POWERSHELL_COMMAND = /^[-/]c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/iu;
/** PowerShell's `-CommandWithArgs` (`-cwa`): the next word is the command, the rest are its `$args`. */
const POWERSHELL_COMMAND_WITH_ARGS = /^[-/](?:commandwithargs|cwa)$/iu;
/** PowerShell's `-File`, which runs a script file, not text from the call. */
const POWERSHELL_FILE = /^[-/]f(?:i(?:le?)?)?$/iu;

/** What a shell program is told to run. */
interface ShellProgram {
  /**
   * The element the shell reads as its command and, for `cmd.exe` and
   * PowerShell, the elements after it, which they read as the rest of the
   * line. A spread element stands for the runtime values it holds.
   */
  readonly parts: readonly TSESTree.Node[];
  readonly reportAt: TSESTree.Node;
  /** The args may have been changed before the call: the command is whatever was put there. */
  readonly unknown: boolean;
  /** PowerShell reads the command, with no other shell before it. */
  readonly powershell: boolean;
}

/** An element of an args list, and the spread in the call's own array it came through. */
interface ArgItem {
  readonly node: TSESTree.Node | null;
  readonly through: TSESTree.Node | null;
}

/** The names a program can go by: its basename read as a shell reads it, and as a Windows path. */
function programNames(text: string): string[] {
  const bare = text.replace(/['"]/gu, '');
  const windows = bare.slice(Math.max(bare.lastIndexOf('/'), bare.lastIndexOf('\\')) + 1);
  return [commandName(text), windows].map((name) => name.toLowerCase().replace(/\.exe$/u, ''));
}

/**
 * The elements a spread in an args list stands for, when it spreads one
 * array literal (inline or held in a binding); `changed` when that binding
 * may change before the call, null when the spread cannot be read.
 */
function spreadItems(
  item: ArgItem,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth: number,
): ArgItem[] | 'changed' | null {
  if (item.node?.type !== AST_NODE_TYPES.SpreadElement) {
    return null;
  }
  const held = argsArrays(item.node.argument, sourceCode, depth + 1);
  const [only] = held;
  if (held.length !== 1 || only === undefined) {
    return null;
  }
  return only.changed ? 'changed' : only.elements.map((node) => ({ node, through: item.through ?? item.node }));
}

/**
 * For `spawn('sh', ['-c', cmd])` (or `execFile`, `bash -lc`, `cmd /c`,
 * `powershell -Command`, `/usr/bin/env sh -c`) run without a shell option,
 * what each list the args can be tells the shell to run (see
 * {@link argsArrays}). Empty when the program is not a known shell, the args
 * are not such an array or no command element is found.
 */
function shellProgramCommands(
  args: readonly TSESTree.CallExpressionArgument[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): ShellProgram[] {
  const [program, list] = args;
  if (
    program === undefined ||
    program.type === AST_NODE_TYPES.SpreadElement ||
    list === undefined ||
    list.type === AST_NODE_TYPES.SpreadElement
  ) {
    return [];
  }
  const text = staticWord(program, sourceCode);
  if (text === null) {
    return [];
  }
  return argsArrays(list, sourceCode).flatMap((held) => {
    const found = shellProgramCommand(text, list, held, sourceCode);
    return found === null ? [] : [found];
  });
}

/**
 * {@link shellProgramCommands} for one list. The args may be an array literal
 * or a binding that holds one; a spread of such an array is read in place. A
 * spread that cannot be read may hold options, so the words after it are
 * still read; one in the place of a POSIX shell's command is not read.
 */
function shellProgramCommand(
  text: string,
  list: TSESTree.Node,
  held: HeldArgs,
  sourceCode: Readonly<TSESLint.SourceCode>,
): ShellProgram | null {
  // A list held in a binding is reported where the call reads it, and an
  // element reached through a spread where the call spreads it.
  const inline = unwrapTypeWrappers(list) === held.array;
  const at = (item: ArgItem): TSESTree.Node => (inline ? (item.through ?? item.node ?? list) : list);
  const unknown: ShellProgram = { parts: [], reportAt: list, unknown: true, powershell: false };
  let name = programNames(text).find((candidate) => SHELL_PROGRAMS.has(candidate));
  let start = 0;
  if (name === 'env') {
    start = envProgramIndex(held.elements, sourceCode);
    const shell = held.elements[start];
    const word = start === -1 || shell === undefined || shell === null ? null : staticWord(shell, sourceCode);
    if (word === null) {
      return null;
    }
    name = programNames(word).find((candidate) => candidate !== 'env' && SHELL_PROGRAMS.has(candidate));
    start += 1;
  }
  if (name === undefined || name === 'env') {
    return null;
  }
  if (held.changed) {
    return unknown;
  }
  const windows = name === 'cmd';
  const powershell = name === 'powershell' || name === 'pwsh';
  const items: ArgItem[] = held.elements.map((node) => ({ node, through: null }));
  let commandFlag = false;
  let spreads = 0;
  for (let index = start; index < items.length; index += 1) {
    const item = items[index] as ArgItem;
    const element = item.node;
    if (element === null) {
      continue;
    }
    if (element.type === AST_NODE_TYPES.SpreadElement) {
      const inner = spreads < MAX_CONST_DEPTH ? spreadItems(item, sourceCode, spreads) : null;
      spreads += 1;
      if (inner === 'changed') {
        return unknown;
      }
      if (inner !== null) {
        items.splice(index, 1, ...inner);
        index -= 1;
      } else if (commandFlag) {
        // The command is the first value of a list that cannot be read.
        return null;
      }
      continue;
    }
    const word = staticWord(element, sourceCode);
    if (windows || powershell) {
      if (powershell && word !== null && POWERSHELL_FILE.test(word)) {
        return null;
      }
      const whole = word !== null && (windows ? /^\/[ck]$/iu.test(word) : POWERSHELL_COMMAND.test(word));
      const first = powershell && word !== null && POWERSHELL_COMMAND_WITH_ARGS.test(word);
      if (!whole && !first) {
        continue;
      }
      // Both shells read every word after the flag as more of the line.
      const rest: ArgItem[] = [];
      const queue = items.slice(index + 1);
      while (queue.length > 0) {
        const next = queue.shift() as ArgItem;
        const inner = spreads < MAX_CONST_DEPTH ? spreadItems(next, sourceCode, spreads) : null;
        if (inner === 'changed') {
          return unknown;
        }
        if (inner === null) {
          rest.push(next);
        } else {
          spreads += 1;
          queue.unshift(...inner);
        }
      }
      const head = rest[0];
      if (head === undefined || rest.some((entry) => entry.node === null)) {
        return null;
      }
      const parts = (first ? [head] : rest).map((entry) => entry.node as TSESTree.Node);
      return { parts, reportAt: at(head), unknown: false, powershell };
    }
    if (commandFlag && (word === null || !/^[-+]/u.test(word))) {
      return { parts: [element], reportAt: at(item), unknown: false, powershell: false };
    }
    if (word === null) {
      // A runtime option before `-c` may be anything; nothing is read.
      return null;
    }
    if (word === '--') {
      continue;
    }
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/u.test(word) || word === '--command') {
      commandFlag = true;
    } else if (VALUED_SHELL_OPTIONS.test(word) || VALUED_LONG_SHELL_OPTIONS.has(word.toLowerCase())) {
      index += 1;
    } else if (!/^[-+]/u.test(word) && !commandFlag) {
      // A script path: the shell runs a file, not text from the call.
      return null;
    }
  }
  return null;
}

/** The expression where `node` (or the in-file `const` it names) builds a string from runtime parts, else null. */
function builtText(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): TSESTree.Node | null {
  let current: TSESTree.Node | null = peelStringWrappers(node, sourceCode);
  for (let depth = 0; current !== null && depth < MAX_CONST_DEPTH; depth += 1) {
    if (isDynamicCommandString(current, sourceCode)) {
      return current;
    }
    current = constStringInit(current, sourceCode);
  }
  return null;
}

/** True when `node` (or the in-file `const` it names) builds a string from runtime parts. */
function buildsCommand(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  return builtText(node, sourceCode) !== null;
}

/** One way a command is built from runtime parts. */
interface CommandBuild {
  /** The expression whose text is read. */
  readonly node: TSESTree.Node;
  /**
   * Where a proof for its runtime parts must hold: the call, or for text put
   * in a binding that is written more than once, the write itself (the
   * binding may be written again before the call runs, in a loop for one).
   */
  readonly sink: TSESTree.Node;
  /** The binding the text is written to, when it is one written more than once. */
  readonly target: TSESLint.Scope.Variable | null;
  /** The `cmd` of `cmd += x`, which stands for the text the binding held before. */
  readonly before: TSESTree.Node | null;
  /**
   * Where the text was built, when it reached the call along an exact move
   * (`const cmd = `ls ${dir}`;`): a string does not change after it is built,
   * so a proof that holds there holds at the call too.
   */
  readonly builtAt?: TSESTree.Node | null;
  /** The parts when they are not the text of `node`: a spread args list is one runtime value. */
  readonly segments?: Segments;
}

/** Assignments that can put a string in a binding. */
const STRING_WRITES: ReadonlySet<string> = new Set(['=', '+=', '||=', '&&=', '??=']);

const LOOPS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

/** The loops around a node, out to the function (or the file) it is in. */
function loopsAround(node: TSESTree.Node): TSESTree.Node[] {
  const loops: TSESTree.Node[] = [];
  for (let current: TSESTree.Node | null | undefined = node.parent; current != null; current = current.parent) {
    if (
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      break;
    }
    if (LOOPS.has(current.type)) {
      loops.push(current);
    }
  }
  return loops;
}

/**
 * True when a write to a binding can only run after `read` has taken its
 * value, so it cannot be what `read` sees: the binding is a `let`, a `const`
 * or a parameter (a `var` is hoisted out of its block) that only the
 * function declaring it uses (no closure reads or writes it, so nothing runs
 * between two of its statements), the write comes later in the text, and no
 * loop holds both, so control cannot come back from the write to the read.
 */
function writtenOnlyAfter(
  variable: TSESLint.Scope.Variable,
  write: TSESTree.Node,
  read: TSESTree.Node,
): boolean {
  const def = variable.defs[0];
  if (def?.type === 'Variable' && def.parent.kind === 'var') {
    return false;
  }
  const home = variable.scope.variableScope;
  if (variable.references.some((reference) => reference.from.variableScope !== home)) {
    return false;
  }
  const around = new Set(loopsAround(read));
  return write.range[0] > read.range[1] && !loopsAround(write).some((loop) => around.has(loop));
}

/**
 * The values a binding is given that `read` can see: its initializer and
 * every assignment to it, but for one that can only run after `read` (see
 * {@link writtenOnlyAfter}). `before` is the binding itself for `+=`, which
 * keeps the text it held.
 */
function writtenValues(
  variable: TSESLint.Scope.Variable,
  read: TSESTree.Node,
): { readonly value: TSESTree.Node; readonly before: TSESTree.Node | null; readonly declared: boolean }[] {
  const values: { value: TSESTree.Node; before: TSESTree.Node | null; declared: boolean }[] = [];
  for (const reference of variable.references) {
    const target = reference.identifier;
    const parent = target.parent;
    if (!reference.isWrite() || parent === undefined || writtenOnlyAfter(variable, target, read)) {
      continue;
    }
    if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.id === target && parent.init !== null) {
      values.push({ value: parent.init, before: null, declared: true });
    } else if (
      parent.type === AST_NODE_TYPES.AssignmentExpression &&
      parent.left === target &&
      STRING_WRITES.has(parent.operator)
    ) {
      values.push({ value: parent.right, before: parent.operator === '+=' ? target : null, declared: false });
    }
  }
  return values;
}

/** True when a value is fixed text in every branch of the `?:`, `||`, `&&` and `??` it is written with. */
function isFixedText(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const inner = peelStringWrappers(node, sourceCode);
  if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
    return isFixedText(inner.consequent, sourceCode) && isFixedText(inner.alternate, sourceCode);
  }
  if (inner.type === AST_NODE_TYPES.LogicalExpression) {
    return isFixedText(inner.left, sourceCode) && isFixedText(inner.right, sourceCode);
  }
  return staticWord(inner, sourceCode) !== null;
}

/**
 * For the parameter of a callback handed to `.then` on `Promise.resolve(x)`:
 * `x`. The shared walk follows this move for a proof only when the callback
 * is not `async`, since an object could be changed through another name
 * meanwhile. Text built from parts is a string, which cannot change, so a
 * command is followed here through an `async` callback too, when nothing
 * else can call the callback or give the parameter another value:
 *
 *  - the callback is an arrow or a function expression without a name,
 *    written in place as the only argument of `.then` (a named one can call
 *    itself or hand itself on);
 *  - it is not a generator, takes exactly this one plain parameter, never
 *    writes it, and (unless it is an arrow) does not mention `arguments`;
 *  - `Promise` is the global one and the file leaves it as it is (see
 *    {@link promiseUntouched}).
 *
 * `exact` is false when the callback is such a parameter of a `.then`
 * callback on `Promise.resolve(x)` but one of these does not hold: the value
 * is then read like any looser move, which only adds reports.
 */
function resolvedThenValue(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): { readonly value: TSESTree.Node; readonly exact: boolean } | null {
  const inner = unwrapTypeWrappers(node);
  const variable =
    inner.type === AST_NODE_TYPES.Identifier ? findVariable(sourceCode.getScope(inner), inner) : null;
  const def = variable?.defs[0];
  if (variable === null || variable.defs.length !== 1 || def?.type !== 'Parameter') {
    return null;
  }
  const fn = def.node;
  const call = fn.parent;
  const unwritten = !variable.references.some((reference) => reference.isWrite());
  const anonymous =
    fn.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    (fn.type === AST_NODE_TYPES.FunctionExpression &&
      fn.id === null &&
      !sourceCode.getTokens(fn).some((token) => token.type === 'Identifier' && token.value === 'arguments'));
  if (
    (fn.type !== AST_NODE_TYPES.ArrowFunctionExpression && fn.type !== AST_NODE_TYPES.FunctionExpression) ||
    fn.params[0] !== def.name ||
    call?.type !== AST_NODE_TYPES.CallExpression ||
    call.arguments[0] !== fn ||
    call.callee.type !== AST_NODE_TYPES.MemberExpression ||
    memberKey(call.callee) !== 'then'
  ) {
    return null;
  }
  const resolve = unwrapTypeWrappers(call.callee.object);
  const [value] = resolve.type === AST_NODE_TYPES.CallExpression ? resolve.arguments : [];
  if (
    resolve.type !== AST_NODE_TYPES.CallExpression ||
    value === undefined ||
    value.type === AST_NODE_TYPES.SpreadElement ||
    resolve.callee.type !== AST_NODE_TYPES.MemberExpression ||
    memberKey(resolve.callee) !== 'resolve' ||
    resolve.callee.object.type !== AST_NODE_TYPES.Identifier ||
    resolve.callee.object.name !== 'Promise'
  ) {
    return null;
  }
  const exact =
    unwritten &&
    anonymous &&
    !fn.generator &&
    fn.params.length === 1 &&
    call.arguments.length === 1 &&
    !call.callee.optional &&
    resolve.arguments.length === 1 &&
    !resolve.callee.computed &&
    isGlobalName(resolve.callee.object, 'Promise', sourceCode) &&
    promiseUntouched(sourceCode);
  return { value, exact };
}

/**
 * Every way the value at `command` is built from runtime parts, as far as it
 * can be read:
 *
 *  - along an exact move (a `const`, a holder, an element, a local function
 *    that returns its parameter, a callback), where its parts can be proven;
 *  - along a looser move, where it is read as the value at the call;
 *  - in each branch of a `?:`, `||`, `&&` or `??` on the way;
 *  - in each value given to a `let`, `var` or parameter the walk ends at
 *    (`let cmd = 'ls'; if (all) cmd += ` ${dir}`;`): text added with `+=`, or
 *    built from the binding itself, follows text that is not known here.
 *
 * Empty when no runtime part is found: fixed text, or a value the rule cannot
 * read as built text (a parameter, a call). Past {@link MAX_CONST_DEPTH}
 * branches or bindings the value is not followed further and is read as it
 * stands: a runtime value there that is not proven itself reports.
 */
function commandBuilds(
  command: TSESTree.Node,
  call: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): CommandBuild[] {
  const builds: CommandBuild[] = [];
  const seen = new Set<TSESTree.Node>();
  const visit = (
    value: TSESTree.Node,
    sink: TSESTree.Node,
    target: TSESLint.Scope.Variable | null,
    depth: number,
  ): void => {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    if (depth > MAX_CONST_DEPTH) {
      // Past the cap the value is not known: unless every branch of it is
      // written as fixed text, it is read as it stands, which reports unless
      // it is proven itself.
      if (!isFixedText(value, sourceCode)) {
        builds.push({ node: value, sink, target, before: null });
      }
      return;
    }
    const steps = flowSteps(value, sink, sourceCode);
    const resolved = resolvedThenValue((steps.at(-1) as { node: TSESTree.Node }).node, sourceCode);
    const exact = [
      ...steps,
      ...(resolved?.exact === true ? flowSteps(resolved.value, sink, sourceCode) : []),
    ].find((step) => buildsCommand(step.node, sourceCode));
    if (exact !== undefined) {
      builds.push({ node: exact.node, sink, target, before: null, builtAt: builtText(exact.node, sourceCode) });
      return;
    }
    const loose = flowSteps(value, sink, sourceCode, 'taint');
    const settled = resolvedThenValue((loose.at(-1) as { node: TSESTree.Node }).node, sourceCode);
    if (
      [...loose, ...(settled === null ? [] : flowSteps(settled.value, sink, sourceCode, 'taint'))].some((step) =>
        buildsCommand(step.node, sourceCode),
      )
    ) {
      builds.push({ node: value, sink, target, before: null });
      return;
    }
    for (const step of loose) {
      const inner = peelStringWrappers(step.node, sourceCode);
      if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
        visit(inner.consequent, sink, target, depth + 1);
        visit(inner.alternate, sink, target, depth + 1);
      } else if (inner.type === AST_NODE_TYPES.LogicalExpression) {
        visit(inner.left, sink, target, depth + 1);
        visit(inner.right, sink, target, depth + 1);
      }
    }
    const last = unwrapTypeWrappers((loose.at(-1) as { node: TSESTree.Node }).node);
    const variable =
      last.type === AST_NODE_TYPES.Identifier ? findVariable(sourceCode.getScope(last), last) : null;
    const def = variable?.defs[0];
    if (
      variable === null ||
      variable.defs.length !== 1 ||
      (def?.type !== 'Variable' && def?.type !== 'Parameter')
    ) {
      return;
    }
    const writes = writtenValues(variable, last);
    for (const write of writes) {
      if (write.before !== null) {
        if (commandSegments(write.value, sourceCode).some((segment) => typeof segment !== 'string')) {
          builds.push({ node: write.value, sink: write.value, target: variable, before: write.before });
        }
        continue;
      }
      // A `let` that keeps its first value is read like a `const`.
      const only = write.declared && variable.references.filter((reference) => reference.isWrite()).length === 1;
      visit(write.value, only ? sink : write.value, only ? target : variable, depth + 1);
    }
  };
  visit(command, call, null, 0);
  return builds;
}

/** True when `callee` is `promisify` or `<x>.promisify` (`util.promisify`). */
function isPromisify(callee: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const info = resolvedCalleeInfo(callee, sourceCode);
  return info !== null && info.name === 'promisify';
}

/** The runner a `child_process` function reference names (`exec`, `cp.execFile`), else null. */
function childProcessRunner(
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null {
  const info = resolvedCalleeInfo(node, sourceCode);
  if (info === null) {
    return null;
  }
  if (
    info.isMember &&
    !(info.objectName !== undefined && CHILD_PROCESS_OBJECT.test(info.objectName))
  ) {
    return null;
  }
  return ALWAYS_SHELL.has(info.name) || CONDITIONAL_SHELL.has(info.name) ? info.name : null;
}

/**
 * The runner a local binding wraps when it was made with
 * `const execAsync = promisify(exec)`, followed through scope; else null.
 */
function promisifiedRunner(
  callee: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null {
  const variable = findVariable(sourceCode.getScope(callee), callee);
  const definition = variable?.defs[0];
  if (definition?.node.type !== AST_NODE_TYPES.VariableDeclarator) {
    return null;
  }
  const init = definition.node.init === null ? null : unwrapTypeWrappers(definition.node.init);
  if (init?.type !== AST_NODE_TYPES.CallExpression || !isPromisify(init.callee, sourceCode)) {
    return null;
  }
  const wrapped = init.arguments[0];
  return wrapped === undefined ? null : childProcessRunner(wrapped, sourceCode);
}

export const noShellInterpolationRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A dynamically-interpolated command string must not flow into a shell runner (`exec`/`execSync`, or `spawn`/`execFile` with a `shell` option that is not `false`), including through `promisify(exec)`. Pass the program and arguments separately.',
      cwe: ['CWE-78'],
      owasp: ['A03:2021'],
      securitySeverity: 9.8,
    },
    schema: [optionSchema],
    messages: {
      shellInterpolation:
        'A dynamically-built command string is passed to `{{callee}}`, which runs it through a shell (a command-injection sink). Pass the program and its arguments separately instead (e.g. `execFile(cmd, [arg1, arg2])`), where no shell re-parses the string.',
    },
  },
  defaultOptions: [{ extraCallees: [], trustEnvironment: false }],
  create(context, [options]) {
    const sourceCode = context.sourceCode;
    const extra = options.extraCallees ?? [];
    const alwaysShell = new Set([...ALWAYS_SHELL, ...extra]);
    const trustEnvironment = options.trustEnvironment === true;

    // Every runtime part already proven harmless: checked against an
    // allowlist or a shell-inert anchored regex, a schema with such a
    // pattern, an in-file constant, or (with `trustEnvironment`) a value
    // from `process.env`. A value that starts a word must not start with `-`
    // (an option) or `#` (a comment); one glued to text before it may. A
    // value in the program name is proven only by a literal allowlist or a
    // constant.
    const proven = new Map<string, boolean>();
    /** A checked value stays checked through a `.replaceAll()` that cannot find its search text (see {@link escapedValue}). */
    const escapeKeepsProof = (part: TSESTree.Node, where: GuardContext, sink: TSESTree.Node): boolean => {
      const value = escapedValue(part);
      // A literal from an allowlist may hold the search text; only a regex refuses it.
      const literals: string[] = [];
      const onLiteral = (text: string): unknown => literals.push(text);
      return value !== null && isProvenSafeValue(value, sink, where, sourceCode, { onLiteral }) && literals.length === 0;
    };
    const provenAt = (part: TSESTree.Node, where: GuardContext, sink: TSESTree.Node): boolean => {
      const key = `${part.range.join(':')}:${where}:${sink.range.join(':')}`;
      let known = proven.get(key);
      if (known === undefined) {
        known =
          isProvenSafeValue(part, sink, where, sourceCode, { trustEnvironment }) || escapeKeepsProof(part, where, sink);
        proven.set(key, known);
      }
      return known;
    };

    /** The parts of a build, then `tail`, and the ones that stand for text the binding held before. */
    const buildSegments = (
      build: CommandBuild,
      tail: Segments,
    ): { readonly segments: Segments; readonly before: ReadonlySet<TSESTree.Node> } => {
      const segments = [
        ...(build.before === null ? [] : [build.before]),
        ...(build.segments ?? commandSegments(build.node, sourceCode)),
        ...tail,
      ];
      const before = new Set<TSESTree.Node>(build.before === null ? [] : [build.before]);
      for (const segment of segments) {
        if (
          build.target !== null &&
          typeof segment !== 'string' &&
          segment.type === AST_NODE_TYPES.Identifier &&
          findVariable(sourceCode.getScope(segment), segment) === build.target
        ) {
          before.add(segment);
        }
      }
      return { segments, before };
    };

    const provenBuild = (build: CommandBuild, tail: Segments, powershell = false): boolean => {
      const { segments, before } = buildSegments(build, tail);
      const provenFor = (sink: TSESTree.Node): boolean =>
        commandReadings(segments, sink, sourceCode, trustEnvironment, before).every((reading) => {
          // A binding that is written again can put other text before the cmdlet or drop its quotes.
          const quoted = powershell && build.target === null && opensCmdletValue(reading.segments);
          return classifyShellParts(reading.segments, reading.opaque).every(
            (part, index) =>
              before.has(part.node) ||
              partContexts(part).every((where) =>
                provenAt(part.node, quoted && index === 0 && where === 'shell' ? 'cmdlet-value' : where, sink),
              ),
          );
        });
      // Text after the command is read at the call, so only a command with
      // nothing after it can be proven where it was built.
      const builtAt = build.builtAt ?? null;
      const elsewhere =
        builtAt !== null && (builtAt.range[0] < build.sink.range[0] || builtAt.range[1] > build.sink.range[1]);
      return provenFor(build.sink) || (elsewhere && !hasRuntime(tail) && provenFor(builtAt));
    };

    /** The shell runner a call names: the callee as written, and as the runner it is. */
    const runnerOf = (
      node: TSESTree.CallExpression,
    ): { readonly direct: CalleeInfo; readonly info: CalleeInfo } | null => {
      const direct = getCalleeInfo(node.callee, sourceCode);
      if (direct === null) {
        return null;
      }
      const wrapped =
        node.callee.type === AST_NODE_TYPES.Identifier ? promisifiedRunner(node.callee, sourceCode) : null;
      // The callee as written, then under the usual names of its imports.
      const info = [direct, resolvedCalleeInfo(node.callee, sourceCode)]
        .map((candidate): CalleeInfo | null =>
          candidate === null || wrapped === null ? candidate : { ...candidate, name: wrapped },
        )
        .find(
          (candidate): candidate is CalleeInfo =>
            candidate !== null &&
            (alwaysShell.has(candidate.name) || CONDITIONAL_SHELL.has(candidate.name)) &&
            // Exclude `regex.exec(...)`: `exec` as a member on a non-child_process
            // object is RegExp.prototype.exec, never a shell runner.
            !(
              candidate.name === 'exec' &&
              candidate.isMember &&
              !(candidate.objectName !== undefined && CHILD_PROCESS_OBJECT.test(candidate.objectName))
            ),
        );
      return info === undefined ? null : { direct, info };
    };

    /** What one reading of a runner call hands to the shell. */
    interface Finding {
      readonly reportAt: TSESTree.Node;
      /** The command is whatever a changed args binding holds. */
      readonly unknown: boolean;
      readonly builds: readonly CommandBuild[];
      /** Text the shell reads after the command: a joined args array, the rest of a `cmd.exe` line. */
      readonly tail: Segments;
      /** PowerShell reads the command itself (see {@link ShellProgram}), with no shell in between. */
      readonly powershell?: boolean;
      /** The expression that is the command. */
      readonly command: TSESTree.Node | null;
    }

    const exactly = (node: TSESTree.Node, sink: TSESTree.Node): CommandBuild => ({
      node,
      sink,
      target: null,
      before: null,
    });
    const findings = (node: TSESTree.CallExpression, info: CalleeInfo): Finding[] => {
      const args = callArguments(node.arguments, sourceCode);
      const command = args[0];
      if (command === undefined || command.type === AST_NODE_TYPES.SpreadElement) {
        return [];
      }
      const runsShell =
        alwaysShell.has(info.name) || (CONDITIONAL_SHELL.has(info.name) && argsRequestShell(args));
      if (!runsShell) {
        // No shell option, but the program is a shell told to run a
        // command: `spawn('sh', ['-c', cmd])`.
        const programs = CONDITIONAL_SHELL.has(info.name) ? shellProgramCommands(args, sourceCode) : [];
        return programs.map((program): Finding => {
          const [head, ...rest] = program.parts;
          if (program.unknown || head === undefined) {
            return { reportAt: program.reportAt, unknown: true, builds: [], tail: [], command: null };
          }
          // `cmd.exe` and PowerShell read the elements after the command as
          // more of the line, so a runtime one is command text like a joined
          // args array.
          const tail = rest.flatMap((part) => [
            ' ',
            ...(part.type === AST_NODE_TYPES.SpreadElement ? [part.argument] : commandSegments(part, sourceCode)),
          ]);
          if (head.type === AST_NODE_TYPES.SpreadElement) {
            const spread = { ...exactly(head.argument, node), segments: [head.argument] };
            return { reportAt: program.reportAt, unknown: false, builds: [spread], tail, command: null };
          }
          // The command may reach the array through a holder, an element, a
          // local identity function or a callback (`holder.value`). Its parts
          // are proven only along an exact move; a looser one still reports.
          const builds = commandBuilds(head, node, sourceCode);
          if (builds.length === 0 && hasRuntime(tail)) {
            builds.push(exactly(head, node));
          }
          // A shell in between removes the quotes PowerShell would read, and
          // a function of the same name from elsewhere may start one.
          const powershell =
            program.powershell &&
            optionsAreInline(args) &&
            isModuleFunction(node.callee, CHILD_PROCESS_MODULE, [...CONDITIONAL_SHELL], sourceCode);
          return { reportAt: program.reportAt, unknown: false, builds, tail, powershell, command: head };
        });
      }
      const shellArgs = CONDITIONAL_SHELL.has(info.name) ? shellArgSegments(args, sourceCode) : null;
      const tail = shellArgs?.segments ?? [];
      const builds = commandBuilds(command, node, sourceCode);
      // The command as written here is always read, whatever else it may hold.
      if (
        isDynamicCommandString(command, sourceCode) &&
        !builds.some((build) => build.node === command && build.sink === node)
      ) {
        builds.push(exactly(command, node));
      }
      const built = builds.length > 0;
      if (!built && hasRuntime(tail)) {
        builds.push(exactly(command, node));
      }
      const reportAt = built || shellArgs === null ? command : shellArgs.node;
      return [{ reportAt, unknown: false, builds, tail, command }];
    };

    /**
     * The positions of the parameters a local function hands to a shell as a
     * command: the whole command of a runner call in its body
     * (`(cmd) => exec(cmd)`), or a word of it that runs as a program
     * (`` exec(`powershell -Command "${cmd}"`) ``). A parameter that is
     * written in the body, or proven there as a program name, is not one.
     */
    const runnerParameters = new WeakMap<TSESTree.Node, readonly number[]>();
    const commandParameters = (fn: NonNullable<ReturnType<typeof localFunction>>): readonly number[] => {
      const known = runnerParameters.get(fn);
      if (known !== undefined) {
        return known;
      }
      runnerParameters.set(fn, []);
      const positions = new Map<TSESLint.Scope.Variable, number>();
      const declared = sourceCode.getDeclaredVariables(fn);
      fn.params.forEach((param, index) => {
        const variable =
          param.type === AST_NODE_TYPES.Identifier
            ? declared.find((candidate) => candidate.defs.some((def) => def.name === param))
            : undefined;
        if (variable !== undefined && variable.defs.length === 1 && !variable.references.some((reference) => reference.isWrite())) {
          positions.set(variable, index);
        }
      });
      const found = new Set<number>();
      // The parameter itself, or a value equal to it along an exact move (`const c = cmd`).
      const mark = (value: TSESTree.Node, sink: TSESTree.Node): void => {
        for (const step of flowSteps(peelStringWrappers(value, sourceCode), sink, sourceCode)) {
          const inner = unwrapTypeWrappers(peelStringWrappers(step.node, sourceCode));
          const variable =
            inner.type === AST_NODE_TYPES.Identifier ? findVariable(sourceCode.getScope(inner), inner) : null;
          const index = variable === null ? undefined : positions.get(variable);
          if (index !== undefined && !provenAt(inner, 'command', sink)) {
            found.add(index);
          }
        }
      };
      const walk = (node: TSESTree.Node): void => {
        if (node.type === AST_NODE_TYPES.CallExpression) {
          const runner = runnerOf(node);
          for (const finding of runner === null ? [] : findings(node, runner.info)) {
            if (finding.builds.length === 0 && finding.command !== null) {
              mark(finding.command, node);
            }
            for (const build of finding.builds) {
              for (const part of classifyShellParts(buildSegments(build, finding.tail).segments)) {
                if (part.commandWord) {
                  mark(part.node, build.sink);
                }
              }
            }
          }
        }
        for (const key of sourceCode.visitorKeys[node.type] ?? []) {
          const child = (node as unknown as Record<string, unknown>)[key];
          for (const entry of Array.isArray(child) ? child : [child]) {
            if (entry !== null && typeof entry === 'object' && 'type' in entry) {
              walk(entry as TSESTree.Node);
            }
          }
        }
      };
      if (positions.size > 0) {
        walk(fn.body);
      }
      const result = [...found];
      runnerParameters.set(fn, result);
      return result;
    };

    const report = (node: TSESTree.Node, callee: string): void => {
      context.report({ node, messageId: 'shellInterpolation', data: { callee } });
    };

    /** A call to a local function that runs its argument as a command is checked like `exec`. */
    const checkLocalRunner = (node: TSESTree.CallExpression): void => {
      if (node.callee.type !== AST_NODE_TYPES.Identifier) {
        return;
      }
      const fn = localFunction(node.callee, sourceCode);
      const positions = fn === null ? [] : commandParameters(fn);
      if (positions.length === 0) {
        return;
      }
      const args = callArguments(node.arguments, sourceCode);
      for (const position of positions) {
        const command = args[position];
        // Past a spread that cannot be laid out the positions are not known.
        if (
          command === undefined ||
          args.slice(0, position + 1).some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)
        ) {
          continue;
        }
        const builds = commandBuilds(command, node, sourceCode);
        if (isDynamicCommandString(command, sourceCode) && !builds.some((build) => build.node === command)) {
          builds.push(exactly(command, node));
        }
        if (builds.some((build) => !provenBuild(build, []))) {
          report(command, node.callee.name);
        }
      }
    };

    return {
      CallExpression(node): void {
        const runner = runnerOf(node);
        if (runner === null) {
          checkLocalRunner(node);
          return;
        }
        const failed = findings(node, runner.info).find(
          (finding) =>
            finding.unknown || finding.builds.some((build) => !provenBuild(build, finding.tail, finding.powershell)),
        );
        if (failed !== undefined) {
          report(failed.reportAt, runner.direct.name);
        } else if (extra.includes(runner.direct.name)) {
          // A configured name is read by its first argument. A helper declared here may take the command elsewhere.
          checkLocalRunner(node);
        }
      },
    };
  },
});
