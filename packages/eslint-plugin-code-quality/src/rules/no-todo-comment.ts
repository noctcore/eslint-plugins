import type { TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'no-todo-comment';

export type NoTodoCommentMode = 'ban' | 'owner-and-expiry';

export interface NoTodoCommentOptions {
  /** `ban` reports every marker; `owner-and-expiry` accepts `TODO(@owner, YYYY-MM-DD)` until the date passes. */
  readonly mode?: NoTodoCommentMode;
  /** The date `owner-and-expiry` compares against, as `YYYY-MM-DD` or a full ISO timestamp. Defaults to today (UTC). Tests set it. */
  readonly now?: string;
}

type RuleOptions = [NoTodoCommentOptions];
type MessageIds = 'banned' | 'missingOwnerAndExpiry' | 'expired';

/*
 * A marker comment is a promise with no owner and, usually, no date: nobody
 * reads it again until the day it matters. `ban` (the default) reports the
 * markers outright, so work goes to the tracker and a known limit is written
 * as a plain fact. `owner-and-expiry` keeps the markers but demands a name and
 * a date, `TODO(@alice, 2027-03-01)`, and reports once the date has passed.
 *
 * Markers are whole words: `TODO` and `FIXME` in any case, `HACK` and `XXX`
 * only in capitals, because "hack" is also plain English. A match inside an
 * identifier (`todoList`, `XXXL`, `my_TODO`) is not a marker. A comment that
 * talks about the markers is reported too and should be reworded. Only comment
 * text is read, never strings or code.
 *
 * The clock is the `now` option so a test never reads real time; when it is
 * unset the rule reads the current UTC date once per linted file. The expiry
 * day itself is still valid: a marker is reported from the day after.
 */
const NOT_WORD = '(?<![\\p{L}\\p{N}_])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}_])';
const MARKER = new RegExp(
  `${NOT_WORD}(?:([Tt][Oo][Dd][Oo]|[Ff][Ii][Xx][Mm][Ee])|(HACK|XXX))${NOT_WORD_AFTER}`,
  'u',
);
const OWNER_AND_EXPIRY = /^\(\s*(@[\w.-]+)\s*,\s*(\d{4}-\d{2}-\d{2})\s*\)/u;
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/u;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum:['ban', 'owner-and-expiry'] },
    now: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}' },
  },
};

/** True when `date` (YYYY-MM-DD) names a real calendar day. */
function isRealDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

interface CommentLine {
  readonly text: string;
  readonly line: number;
  readonly column: number;
}

/** The lines of a comment with the position of each line's first character of text. */
function commentLines(comment: TSESTree.Comment): CommentLine[] {
  const open = 2;
  return comment.value.split('\n').map((text, index) => ({
    text,
    line: comment.loc.start.line + index,
    column: index === 0 ? comment.loc.start.column + open : 0,
  }));
}

export const noTodoCommentRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Ban TODO, FIXME, HACK and XXX comment markers, or in `owner-and-expiry` mode require `TODO(@owner, YYYY-MM-DD)` and report it once the date has passed.',
    },
    schema: [optionSchema],
    messages: {
      banned:
        'A `{{marker}}` comment is a promise nobody owns. Do it now, put it in the tracker and delete the comment, or state what the code does today as a plain fact.',
      missingOwnerAndExpiry:
        'A `{{marker}}` comment needs an owner and an expiry date: `{{marker}}(@owner, YYYY-MM-DD)`, with a real date.',
      expired:
        'This `{{marker}}` expired on {{date}} and {{owner}} has not resolved it. Do the work, move it to the tracker, or renew the date on purpose.',
    },
  },
  defaultOptions: [{ mode: 'ban' }],
  create(context, [options]) {
    const mode = options.mode ?? 'ban';
    const today =
      options.now !== undefined && ISO_DATE_PREFIX.test(options.now)
        ? options.now.slice(0, 10)
        : new Date().toISOString().slice(0, 10);

    function checkLine({ text, line, column }: CommentLine): void {
      const found = MARKER.exec(text);
      if (found === null) {
        return;
      }
      const marker = found[0].toUpperCase();
      const loc = {
        start: { line, column: column + found.index },
        end: { line, column: column + found.index + found[0].length },
      };
      if (mode === 'ban') {
        context.report({ loc, messageId: 'banned', data: { marker } });
        return;
      }
      const tag = OWNER_AND_EXPIRY.exec(text.slice(found.index + found[0].length));
      const owner = tag?.[1];
      const date = tag?.[2];
      if (owner === undefined || date === undefined || !isRealDate(date)) {
        context.report({ loc, messageId: 'missingOwnerAndExpiry', data: { marker } });
      } else if (date < today) {
        context.report({ loc, messageId: 'expired', data: { marker, owner, date } });
      }
    }

    return {
      Program(): void {
        for (const comment of context.sourceCode.getAllComments()) {
          commentLines(comment).forEach(checkLine);
        }
      },
    };
  },
});
