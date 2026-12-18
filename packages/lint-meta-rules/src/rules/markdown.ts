/**
 * Line-level markdown reading shared by the docs rules: "is this line prose, or
 * inside a code fence?". A fence closes only on a marker of its own family and at
 * least its own length, so a three-backtick line inside a four-backtick block
 * does not end it.
 */

export interface MarkdownLine {
  /** 1-based line number in the source. */
  readonly line: number;
  readonly text: string;
  /**
   * The info string of the fence this line is inside (`bash`, `''`), `'indented'` for
   * an indented code block, or `null` for prose.
   */
  readonly fence: string | null;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/u;

/**
 * Every line after the frontmatter, with the fence it sits in. The fence
 * marker lines themselves are left out: they are neither prose nor code.
 */
export function markdownLines(source: string): MarkdownLine[] {
  const lines = source.split('\n');
  const out: MarkdownLine[] = [];
  let cursor = 0;

  // Frontmatter only counts when it is closed: an unclosed leading `---` is a
  // thematic break, and must not swallow the file.
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (close !== -1) cursor = close + 1;
  }

  let open: { marker: string; info: string } | null = null;
  let previousBlank = true;
  let previousIndentedCode = false;
  let inListItem = false;
  for (let index = cursor; index < lines.length; index += 1) {
    const text = lines[index] ?? '';
    const fence = FENCE.exec(text);
    if (fence !== null) {
      const marker = fence[1] ?? '';
      if (open === null) {
        open = { marker, info: (fence[2] ?? '').trim() };
        continue;
      }
      // A closing fence is a marker of the same family and at least the same
      // length with nothing after it: a line with an info string stays content.
      if (marker[0] === open.marker[0] && marker.length >= open.marker.length && (fence[2] ?? '').trim() === '') {
        open = null;
        continue;
      }
    }
    const blank = text.trim() === '';
    // Four spaces or a tab, after a blank line (or another indented line), outside a list item.
    const indented: boolean = open === null && !blank && /^(?: {4}|\t)/u.test(text) && (previousBlank || previousIndentedCode) && !inListItem;
    if (open === null && !blank && !indented) {
      inListItem = /^\s{0,3}(?:[-*+]|\d+[.)])\s/u.test(text) || (inListItem && /^\s/u.test(text));
    }
    previousBlank = blank;
    previousIndentedCode = indented || (blank && previousIndentedCode);
    out.push({ line: index + 1, text, fence: open === null ? (indented ? 'indented' : null) : open.info });
  }
  return out;
}
