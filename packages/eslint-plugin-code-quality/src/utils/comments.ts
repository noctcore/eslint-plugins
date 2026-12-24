import type { TSESTree } from '@typescript-eslint/utils';

// The lines of a block comment with their leading `*` markers stripped.
function blockLines(comment: TSESTree.Comment): string[] {
  return comment.value.split('\n').map((line) => line.replace(/^\s*\*?/u, ''));
}

/** Normalized text of a comment: trimmed for line comments, block comments
 * joined into one line with leading `*` markers stripped. */
export function commentText(comment: TSESTree.Comment): string {
  return comment.type === 'Line' ? comment.value.trim() : blockLines(comment).join(' ').trim();
}

// A blank line, or a line that opens a list item.
const PARAGRAPH_BREAK = /\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/u;

/** The text of a comment, cut where a block comment starts a paragraph or a list item. */
export function commentParagraphs(comment: TSESTree.Comment): string[] {
  if (comment.type === 'Line') {
    return [comment.value.trim()];
  }
  return blockLines(comment)
    .join('\n')
    .split(PARAGRAPH_BREAK)
    .map((paragraph) => paragraph.replaceAll('\n', ' ').trim());
}

/** A JSDoc block (`/** ... `): exempt from prose-style comment rules so API
 * documentation can describe behavior freely. */
export function looksLikeJsDoc(comment: TSESTree.Comment): boolean {
  return comment.type === 'Block' && comment.value.startsWith('*');
}

// A line comment with nothing but indentation before it.
function isOwnLine(comment: TSESTree.Comment, lines: readonly string[]): boolean {
  const { line, column } = comment.loc.start;
  return comment.type === 'Line' && lines[line - 1]?.slice(0, column).trim() === '';
}

// Ends with `.`, `!`, `?` or `:`, before any closing quote or bracket.
const SENTENCE_END = /[.!?:]["'`)\]]*$/u;
// Tool directives and region markers are not prose: they neither leave a sentence
// open nor carry one on. They start with `@`, `$`, `#` or `/`, with a tool's name
// (`cspell:disable`, `stylelint-disable`, `prettier-ignore`) or with a known word.
const DIRECTIVE =
  /^(?:[@$#/]|[\w-]+(?::(?=\S)|-(?:disable|ignore|lint))|(?:eslint|noinspection|(?:end)?region)\b|(?:istanbul|c8|v8)\s+ignore)/u;

/** True when the comment's sentence goes on: prose with no end mark. */
function isOpenSentence(text: string): boolean {
  return /\p{L}/u.test(text) && !SENTENCE_END.test(text) && !DIRECTIVE.test(text);
}

/** True when `comments[index]` is a later line of a sentence that an own-line
 * comment directly above it has not ended. */
export function continuesLineAbove(
  comments: readonly TSESTree.Comment[],
  index: number,
  lines: readonly string[],
): boolean {
  const comment = comments[index]!;
  const above = comments[index - 1];
  return (
    above !== undefined &&
    above.loc.start.line === comment.loc.start.line - 1 &&
    isOwnLine(above, lines) &&
    isOwnLine(comment, lines) &&
    isOpenSentence(commentText(above))
  );
}

/** The text of `comments[index]` with the lines that carry its sentence on: the
 * line comments directly below that start in lower case. A block comment gives
 * its first paragraph. */
export function continuedSentence(
  comments: readonly TSESTree.Comment[],
  index: number,
  lines: readonly string[],
): string {
  let previous = comments[index]!;
  if (previous.type === 'Block') {
    return commentParagraphs(previous).find((paragraph) => paragraph !== '') ?? '';
  }
  let text = commentText(previous);
  const parts = [text];
  for (let next = index + 1; isOwnLine(previous, lines) && isOpenSentence(text); next++) {
    const comment = comments[next];
    if (
      comment === undefined ||
      comment.loc.start.line !== previous.loc.start.line + 1 ||
      !isOwnLine(comment, lines) ||
      !/^\p{Ll}/u.test(commentText(comment)) ||
      DIRECTIVE.test(commentText(comment))
    ) {
      break;
    }
    previous = comment;
    text = commentText(comment);
    parts.push(text);
  }
  return parts.join(' ');
}
