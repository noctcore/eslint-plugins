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
 * Dollar quotes (`$$`, `$tag$`) depend on what they quote. The body of a `DO`
 * block runs as the migration runs, so it is read as code, and the literals and
 * comments inside it are handled as anywhere else. Every other dollar-quoted
 * string (a `COMMENT ... IS $$...$$`, a function body) is a literal and is
 * blanked, so an apostrophe or a `--` inside it cannot throw the rest of the
 * file off. Two blind spots follow: SQL inside a function body, and SQL built
 * as a string and run with `EXECUTE`.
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
  /** `do-body`: a dollar-quoted string the lexer read as the body of a `DO`. */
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
      blank(code, start + 1, index);
      literals.push({
        kind: char === "'" ? 'string' : 'identifier',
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
          const body = lexSql(text.slice(bodyStart, close));
          if (body.unterminated !== null) return openAt('DO body', start);
          for (let offset = 0; offset < body.code.length; offset += 1) {
            code[bodyStart + offset] = body.code[offset] ?? ' ';
            display[bodyStart + offset] = body.display[offset] ?? ' ';
          }
          const lineOffset = lineAt(text, bodyStart) - 1;
          for (const comment of body.lineComments) {
            lineComments.push({ line: comment.line + lineOffset, text: comment.text });
          }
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
