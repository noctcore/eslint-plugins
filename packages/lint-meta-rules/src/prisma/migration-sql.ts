/*
 * Just enough of PostgreSQL's lexer to tell a statement from prose.
 *
 * A migration rule matches keywords, and a migration's comments routinely say
 * "DROP POLICY" or "ENABLE ROW LEVEL SECURITY" while explaining why the SQL
 * below does something else. So the text is split into what Postgres executes
 * and what it does not, keeping every offset: comments and the contents of
 * string literals and quoted identifiers become spaces (newlines stay, so line
 * numbers hold), and the keyword search runs on what is left.
 *
 * The body of a `DO` block runs as the migration runs, so it is read as code,
 * whichever way it is quoted: `DO $$...$$`, `DO $tag$...$tag$`, `DO '...'` or
 * `DO E'...'` (each also after `LANGUAGE <name>`). A quoted body is unescaped
 * first (`''`, and the backslash escapes of an `E` string, where an escaped line
 * feed or carriage return is lexed as the line break Postgres runs it as), and
 * the literals and comments inside it are then handled as anywhere else. The
 * body's span is recorded (`do-body`), so a reader can tell a statement that
 * runs only if the block's control flow reaches it. Every other string and
 * dollar-quoted string (a `COMMENT ... IS $$...$$`, a function body) is a
 * literal and is blanked, so an apostrophe or a `--` inside it cannot throw the
 * rest of the file off. Two blind spots follow: SQL inside a function body, and
 * SQL built as a string and run with `EXECUTE`.
 *
 * A line comment ends at a line feed or a carriage return, whichever comes
 * first, as in Postgres: what follows a bare carriage return is executed.
 *
 * Anything left open at the end of the file (a string, a quoted identifier, a
 * block comment) is reported as unterminated rather than guessed at, so a
 * lexing slip fails closed instead of masking the rest of the file.
 */

export interface SqlComment {
  /** 1-based line of the `--`. */
  readonly line: number;
  /** The comment from `--` to the end of the line, trimmed. */
  readonly text: string;
}

/**
 * One quoted thing of the text, as the lexer delimited it. `start` is the
 * opening quote or dollar delimiter, `end` one past the closing one, and
 * `bodyStart`..`bodyEnd` what stands between them.
 */
export interface SqlLiteral {
  /** `do-body`: a string or dollar-quoted string the lexer read as the body of a `DO`. */
  readonly kind: 'string' | 'identifier' | 'dollar' | 'do-body';
  readonly start: number;
  readonly end: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

export interface LexedSql {
  /** The text with comments and literal/identifier contents blanked. Same length as the input. */
  readonly code: string;
  /** The text with only comments blanked, for reading names and quoting a statement back. */
  readonly display: string;
  /** Every `--` line comment, in order. */
  readonly lineComments: readonly SqlComment[];
  /** Every string literal, quoted identifier and dollar-quoted string of the text itself, in order. */
  readonly literals: readonly SqlLiteral[];
  /** Set when a construct is still open at the end of the file. */
  readonly unterminated: { readonly what: string; readonly line: number } | null;
}

/** Postgres takes every non-ASCII character as an identifier character (UTF-16 units here). */
const IDENTIFIER_CHAR = /[A-Za-z0-9_$\u0080-￿]/u;
/** A dollar-quote delimiter at `lastIndex`: `$$` or `$tag$`, the tag as long as it is written. */
const DOLLAR_DELIMITER = /\$(?:[A-Za-z_\u{80}-\u{10FFFF}][A-Za-z0-9_\u{80}-\u{10FFFF}]*)?\$/uy;
/**
 * Code that ends where a DO body starts: `DO` or `DO LANGUAGE <name>`, tested
 * against everything lexed so far (comments already blanked), so any amount of
 * comment or whitespace may sit between DO and its body.
 */
const BEFORE_DO_BODY =
  /(?:^|[^A-Za-z0-9_$\u{80}-\u{10FFFF}])DO(?:\s+LANGUAGE\s+(?:"[^"]*"|[A-Za-z_\u{80}-\u{10FFFF}][A-Za-z0-9_$\u{80}-\u{10FFFF}]*))?\s*$/iu;

/** What a backslash escape of an `E'...'` string stands for, from the character after the backslash. */
const ESCAPE = /\\(?:[0-7]{1,3}|x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[\s\S])/uy;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { b: ' ', f: ' ', n: '\n', r: '\r', t: ' ' };

/**
 * The character one backslash escape stands for, kept to one UTF-16 unit. A
 * line feed or carriage return stays one (Postgres runs it as a line break, so
 * a `--` comment before it ends there); any other control character reads as a
 * space.
 */
function unescapeOne(escape: string): string {
  const body = escape.slice(1);
  let point: number | null = null;
  if (/^[0-7]+$/u.test(body)) point = Number.parseInt(body, 8);
  else if (/^x[0-9A-Fa-f]+$/u.test(body)) point = Number.parseInt(body.slice(1), 16);
  else if (/^[uU][0-9A-Fa-f]+$/u.test(body)) point = Number.parseInt(body.slice(1), 16);
  if (point === null) return SIMPLE_ESCAPES[body] ?? body;
  if (point === 0x0a || point === 0x0d) return String.fromCharCode(point);
  return point < 0x20 || point > 0xffff ? ' ' : String.fromCharCode(point);
}

/**
 * The value of the string literal whose contents are `text[from, to)`, with the
 * offset in `text` each character of the value came from.
 */
function unescapeLiteral(text: string, from: number, to: number, backslashEscapes: boolean): { value: string; positions: number[] } {
  let value = '';
  const positions: number[] = [];
  let index = from;
  while (index < to) {
    if (text[index] === "'" && text[index + 1] === "'") {
      value += "'";
      positions.push(index);
      index += 2;
      continue;
    }
    if (backslashEscapes && text[index] === '\\') {
      ESCAPE.lastIndex = index;
      const escape = ESCAPE.exec(text)?.[0] ?? '\\';
      const length = Math.min(escape.length, to - index);
      value += unescapeOne(text.slice(index, index + length));
      positions.push(index);
      index += length;
      continue;
    }
    value += text[index] ?? '';
    positions.push(index);
    index += 1;
  }
  return { value, positions };
}

/** Whether a quote at `start` may open a DO body: the code before it ends in a word or a quoted name. */
function mayFollowDo(code: readonly string[], start: number): boolean {
  let index = start - 1;
  while (index >= 0 && /\s/u.test(code[index] ?? '')) index -= 1;
  return index >= 0 && (IDENTIFIER_CHAR.test(code[index] ?? '') || code[index] === '"');
}

/** Blank every non-newline character in `[start, end)`. */
function blank(chars: string[], start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    if (chars[index] !== '\n') chars[index] = ' ';
  }
}

/** The 1-based line of `offset` in `text`. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (text[index] === '\n') line += 1;
  }
  return line;
}

/** Split migration SQL into code and non-code; see the file comment. */
export function lexSql(text: string): LexedSql {
  // UTF-16 units, the same units `text[index]` and every offset use. A blanked
  // range always starts and ends on ASCII, so a surrogate pair is blanked whole
  // or not at all.
  const code = text.split('');
  const display = text.split('');
  const lineComments: SqlComment[] = [];
  const literals: SqlLiteral[] = [];
  let index = 0;

  const openAt = (what: string, start: number): LexedSql => {
    blank(code, start, text.length);
    return {
      code: code.join(''),
      display: display.join(''),
      lineComments,
      literals,
      unterminated: { what, line: lineAt(text, start) },
    };
  };

  /**
   * Read a DO body as SQL: lex its value (`body`, each character from
   * `positions[i]` of the text) and write the result over `[from, to)`.
   * Answers `false` when something is left open inside it.
   */
  const inlineDoBody = (body: string, positions: readonly number[], from: number, to: number): boolean => {
    const lexed = lexSql(body);
    if (lexed.unterminated !== null) return false;
    blank(code, from, to);
    blank(display, from, to);
    for (let offset = 0; offset < body.length; offset += 1) {
      const at = positions[offset] ?? from;
      // A line break that an escape (`\n`, `\012`) stands for is lexed as one,
      // but written back as a space: the text has no line break there, and the
      // line numbers of everything after it must hold.
      const escapedBreak = (body[offset] === '\n' || body[offset] === '\r') && text[at] !== body[offset];
      code[at] = escapedBreak ? ' ' : (lexed.code[offset] ?? ' ');
      display[at] = escapedBreak ? ' ' : (lexed.display[offset] ?? ' ');
    }
    const lineOffset = lineAt(text, from) - 1;
    for (const comment of lexed.lineComments) {
      lineComments.push({ line: comment.line + lineOffset, text: comment.text });
    }
    return true;
  };

  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '-' && next === '-') {
      let end = index;
      while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end += 1;
      lineComments.push({ line: lineAt(text, index), text: text.slice(index, end).trim() });
      blank(code, index, end);
      blank(display, index, end);
      index = end;
      continue;
    }

    if (char === '/' && next === '*') {
      // Postgres block comments nest.
      const start = index;
      let depth = 0;
      while (index < text.length) {
        if (text[index] === '/' && text[index + 1] === '*') {
          depth += 1;
          index += 2;
        } else if (text[index] === '*' && text[index + 1] === '/') {
          depth -= 1;
          index += 2;
          if (depth === 0) break;
        } else {
          index += 1;
        }
      }
      if (depth !== 0) {
        blank(display, start, text.length);
        return openAt('block comment', start);
      }
      blank(code, start, index);
      blank(display, start, index);
      continue;
    }

    if (char === "'" || char === '"') {
      const start = index;
      const previous = text[index - 1] ?? '';
      const beforePrevious = text[index - 2] ?? '';
      // E'...' strings take backslash escapes; `E` must be a token of its own.
      const backslashEscapes =
        char === "'" && (previous === 'E' || previous === 'e') && !IDENTIFIER_CHAR.test(beforePrevious);
      index += 1;
      let closed = false;
      while (index < text.length) {
        const current = text[index];
        if (backslashEscapes && current === '\\') {
          index += 2;
          continue;
        }
        if (current === char) {
          if (text[index + 1] === char) {
            index += 2;
            continue;
          }
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) return openAt(char === "'" ? 'string literal' : 'quoted identifier', start);
      const prefixStart = backslashEscapes ? start - 1 : start;
      const isDoBody =
        char === "'" && mayFollowDo(code, prefixStart) && BEFORE_DO_BODY.test(code.slice(0, prefixStart).join(''));
      if (isDoBody) {
        const { value, positions } = unescapeLiteral(text, start + 1, index, backslashEscapes);
        if (!inlineDoBody(value, positions, start + 1, index)) return openAt('DO body', start);
      } else {
        blank(code, start + 1, index);
      }
      literals.push({
        kind: isDoBody ? 'do-body' : char === "'" ? 'string' : 'identifier',
        start,
        end: index + 1,
        bodyStart: start + 1,
        bodyEnd: index,
      });
      index += 1;
      continue;
    }

    if (char === '$' && !IDENTIFIER_CHAR.test(text[index - 1] ?? '')) {
      DOLLAR_DELIMITER.lastIndex = index;
      const delimiter = DOLLAR_DELIMITER.exec(text)?.[0];
      if (delimiter !== undefined) {
        const start = index;
        const bodyStart = start + delimiter.length;
        // As in Postgres, the body ends at the first copy of its delimiter,
        // whatever precedes it (`END$$` included).
        const close = text.indexOf(delimiter, bodyStart);
        const isDoBody = BEFORE_DO_BODY.test(code.slice(0, start).join(''));
        if (close === -1) return openAt(isDoBody ? 'DO body' : 'dollar-quoted string', start);
        if (isDoBody) {
          // The body runs with the migration: read it as SQL in its own right.
          const positions = Array.from({ length: close - bodyStart }, (_, offset) => bodyStart + offset);
          if (!inlineDoBody(text.slice(bodyStart, close), positions, bodyStart, close)) return openAt('DO body', start);
        } else {
          blank(code, bodyStart, close);
        }
        literals.push({
          kind: isDoBody ? 'do-body' : 'dollar',
          start,
          end: close + delimiter.length,
          bodyStart,
          bodyEnd: close,
        });
        index = close + delimiter.length;
        continue;
      }
    }

    index += 1;
  }

  return { code: code.join(''), display: display.join(''), lineComments, literals, unterminated: null };
}

/**
 * Whether `[start, end)` of the text overlaps the body of a `DO` block. A
 * statement there runs only if the block's control flow reaches it.
 */
export function overlapsDoBody(lexed: LexedSql, start: number, end: number): boolean {
  return lexed.literals.some((literal) => literal.kind === 'do-body' && start < literal.bodyEnd && literal.bodyStart < end);
}

/** One statement of lexed SQL. */
export interface SqlStatement {
  /** Comments, literal contents and quoted names blanked. */
  readonly code: string;
  /** Comments blanked only. */
  readonly display: string;
  /** Offset of the statement in the file. */
  readonly start: number;
  /** Whether a semicolon ended it (the last statement of a file may have none). */
  readonly terminated: boolean;
}

/** The statements of lexed SQL, split on the semicolons the lexer left as code. */
export function splitStatements(lexed: LexedSql): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  for (let index = 0; index <= lexed.code.length; index += 1) {
    if (index === lexed.code.length || lexed.code[index] === ';') {
      const code = lexed.code.slice(start, index);
      if (index < lexed.code.length || code.trim() !== '') {
        statements.push({
          code,
          display: lexed.display.slice(start, index),
          start,
          terminated: index < lexed.code.length,
        });
      }
      start = index + 1;
    }
  }
  return statements;
}
