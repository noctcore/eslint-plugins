/**
 * Which findings are judged, and how they are shown to a judge.
 *
 * Nobody picks: production code comes first, and within it the order is that
 * of the finding keys, which are hashes. A rule with few findings is judged in
 * full; past that, a cap per project keeps one codebase's habits from being
 * the whole sample.
 */
import type { Location } from './baseline';
import { pathClass, sourceLines } from './files';

/** Findings judged per rule; a rule with no more than this is judged in full. */
export const SAMPLE_SIZE = 30;
/** Of those, at most this many from one project. */
export const PER_PROJECT = 5;

/** One rule's sample, in the order it is judged. */
export function sampleRule(findings: readonly Location[]): Location[] {
  const rank = (l: Location): number => (pathClass(l.path) === 'production' ? 0 : 1);
  const ordered = [...findings].sort((a, b) => rank(a) - rank(b) || (a.key < b.key ? -1 : 1));
  if (ordered.length <= SAMPLE_SIZE) return ordered;
  const taken = new Map<string, number>();
  const sample: Location[] = [];
  for (const finding of ordered) {
    const count = taken.get(finding.project) ?? 0;
    if (count >= PER_PROJECT) continue;
    taken.set(finding.project, count + 1);
    sample.push(finding);
    if (sample.length === SAMPLE_SIZE) break;
  }
  return sample;
}

/** The lines around a finding, numbered, with the reported one marked. */
export function excerpt(source: string, line: number, context: number): string {
  const lines = sourceLines(source);
  const from = Math.max(1, line - context);
  const to = Math.min(lines.length, line + context);
  const width = String(to).length;
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const number = from + i;
    // Third-party text goes to a terminal: control characters would be read as commands there.
    const text = (lines[number - 1] ?? '').slice(0, 400).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, '?');
    return `${number === line ? '>' : ' '} ${String(number).padStart(width)} | ${text}`;
  }).join('\n');
}
