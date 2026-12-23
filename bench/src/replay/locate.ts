/**
 * Where a fix happened, so a report can be tied to it or not.
 *
 * A real file has more than one sink, and most survive the fix untouched: a
 * client with forty configured endpoints, of which one took a user value.
 * Counting every report in the file would credit a rule for the other
 * thirty-nine before the fix and charge it for them after. So a report counts
 * only when it is **near the fix**: the innermost function around it holds a
 * line the fix changed on that side (a module-level report: within
 * {@link MODULE_LEVEL_RADIUS} lines of one). A guard added at the top of a
 * function therefore ties the sink further down to the fix, while a sink in an
 * untouched function stays out of both sides.
 */
import { isFunctionNode, parseSource } from '../variants/ast';

/** How far a module-level report may sit from a changed line and still count. */
export const MODULE_LEVEL_RADIUS = 3;

/** Lines changed on each side, 1-based. An insertion also touches the old lines around it, and a deletion the new ones. */
export interface Touched {
  readonly before: ReadonlySet<number>;
  readonly after: ReadonlySet<number>;
}

/** Above this many cells the middle of the diff is taken as changed wholesale instead of aligned. */
const MAX_CELLS = 16_000_000;

/** A line diff: common prefix and suffix trimmed, the middle aligned by longest common subsequence. */
export function touchedLines(beforeText: string, afterText: string): Touched {
  const a = beforeText.split(/\r?\n/u);
  const b = afterText.split(/\r?\n/u);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const before = new Set<number>();
  const after = new Set<number>();
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return { before, after };

  // keep[i] / keepB[j]: whether a[start + i] / b[start + j] is part of the common subsequence.
  const keepA = new Uint8Array(n);
  const keepB = new Uint8Array(m);
  if (n > 0 && m > 0 && (n + 1) * (m + 1) <= MAX_CELLS) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] =
          a[start + i] === b[start + j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        keepA[i++] = 1;
        keepB[j++] = 1;
      } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) i++;
      else j++;
    }
  }
  // Walk both sides in step; each run of changes marks its own lines, and an
  // insertion or deletion with nothing opposite marks the neighbours opposite.
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && keepA[i] === 1 && keepB[j] === 1) {
      i++;
      j++;
      continue;
    }
    const fromI = i;
    const fromJ = j;
    while (i < n && keepA[i] !== 1) i++;
    while (j < m && keepB[j] !== 1) j++;
    for (let k = fromI; k < i; k++) before.add(start + k + 1);
    for (let k = fromJ; k < j; k++) after.add(start + k + 1);
    if (i === fromI) {
      before.add(start + fromI);
      before.add(start + fromI + 1);
    }
    if (j === fromJ) {
      after.add(start + fromJ);
      after.add(start + fromJ + 1);
    }
  }
  return { before, after };
}

/** A place in a source: a 1-based line and a 0-based column, as the AST gives them. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** The text of one function: from `start`, up to and not including `end`. */
export interface Span {
  readonly start: Position;
  readonly end: Position;
}

/** The spans of every function in a source, outer before inner, for {@link nearTouched}. */
export function functionSpans(source: string, lintPath: string): Span[] {
  return parseSource(source, lintPath)
    .nodes.filter(isFunctionNode)
    .map((node) => ({ start: node.loc.start, end: node.loc.end }));
}

function isBefore(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.column < b.column);
}

/**
 * Whether a report at `position` is near a touched line: same innermost function, or close at module level.
 * The function is chosen by position, so a sink on the line where its own callback starts stays in the outer
 * function; the touched lines are then compared by line. `spans` lists an outer function before the ones in it,
 * so the last that holds the position is the innermost.
 */
export function nearTouched(position: Position, spans: readonly Span[], touched: ReadonlySet<number>): boolean {
  let region: Span | null = null;
  for (const span of spans) {
    if (!isBefore(position, span.start) && isBefore(position, span.end)) region = span;
  }
  const from = region?.start.line ?? position.line - MODULE_LEVEL_RADIUS;
  const to = region?.end.line ?? position.line + MODULE_LEVEL_RADIUS;
  for (const t of touched) if (t >= from && t <= to) return true;
  return false;
}
