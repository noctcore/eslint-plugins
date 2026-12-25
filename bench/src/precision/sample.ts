/**
 * Which findings are judged, and how they are shown to a judge.
 *
 * Nobody picks: production code comes first, and within it the order is that
 * of the finding keys, which are hashes. A rule with few findings is judged in
 * full; past that, a cap per project keeps one codebase's habits from being
 * the whole sample.
 */
import type { Location, ProjectBaseline } from './baseline';
import { pathClass, printable, sourceLines } from './files';
import type { PrecisionProject } from './manifest';

/**
 * The most findings judged per rule. A rule with no more than this is judged in
 * full; one with more can get fewer, when its findings sit in few projects.
 */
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

/**
 * The manifest's project, or null when it pins another commit than the record
 * was made at. Recorded lines point into the recorded commit only.
 */
export function projectAsRecorded(repo: string, projects: readonly PrecisionProject[], record: { readonly projects: Readonly<Record<string, Pick<ProjectBaseline, 'commit'>>> }): PrecisionProject | null {
  const commit = record.projects[repo]?.commit;
  return projects.find((p) => p.repo === repo && p.commit === commit) ?? null;
}

/** The lines around a finding, numbered, with the reported one marked. */
export function excerpt(source: string, line: number, context: number): string {
  const lines = sourceLines(source);
  const from = Math.max(1, line - context);
  const to = Math.min(lines.length, line + context);
  const width = String(to).length;
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const number = from + i;
    const text = printable((lines[number - 1] ?? '').slice(0, 400));
    return `${number === line ? '>' : ' '} ${String(number).padStart(width)} | ${text}`;
  }).join('\n');
}
