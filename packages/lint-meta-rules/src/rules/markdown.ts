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
  /** The info string of the fence this line is inside (`bash`, `''`), or `null` for prose. */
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

  if (lines[0]?.trim() === '---') {
    cursor = 1;
    while (cursor < lines.length && lines[cursor]?.trim() !== '---') cursor += 1;
    cursor += 1;
  }

  let open: { marker: string; info: string } | null = null;
  for (let index = cursor; index < lines.length; index += 1) {
    const text = lines[index] ?? '';
    const fence = FENCE.exec(text);
    if (fence !== null) {
      const marker = fence[1] ?? '';
      if (open === null) {
        open = { marker, info: (fence[2] ?? '').trim() };
        continue;
      }
      if (marker[0] === open.marker[0] && marker.length >= open.marker.length) {
        open = null;
        continue;
      }
    }
    out.push({ line: index + 1, text, fence: open === null ? null : open.info });
  }
  return out;
}
