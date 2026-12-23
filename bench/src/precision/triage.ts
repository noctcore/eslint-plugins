/**
 * The verdicts on findings (`bench/precision/triage.json`), and what they say
 * about a rule.
 *
 * Every verdict comes from agents: two judge the same finding without seeing
 * each other's answer, and a third settles a disagreement or it stays
 * debatable. All the answers are stored, so how often two agreed can be stated.
 */
import { existsSync, readFileSync } from 'node:fs';

import { isCommitSha } from '../replay/manifest';

/** What each verdict means. Fixed before any finding was judged. */
export const VERDICTS = {
  true: 'the defect the rule\'s docs describe is present on that line',
  'false-alarm': 'it is not, including every limit the docs admit to',
  debatable: 'the pattern is there, but whether it matters depends on the project\'s own policy, or the judges disagreed',
} as const;

export type Verdict = keyof typeof VERDICTS;

export interface TriageEntry {
  /** The finding's key; see `findingKeys`. */
  readonly key: string;
  readonly project: string;
  /** The project's commit the finding was judged at, which is what `line` refers to. */
  readonly commit: string;
  readonly rule: string;
  readonly path: string;
  readonly line: number;
  readonly verdict: Verdict;
  readonly reason: string;
  /** Who judged. No person reviews these. */
  readonly reviewer: 'agent';
  /** The first and second judge's independent answers, and the third's when there was one. */
  readonly judged: readonly [Verdict, Verdict] | readonly [Verdict, Verdict, Verdict];
}

export class TriageError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The triage file has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'TriageError';
  }
}

function isVerdict(value: unknown): value is Verdict {
  return typeof value === 'string' && Object.hasOwn(VERDICTS, value);
}

/** The verdict the judges' answers add up to: what two agreed on, else the third's, else debatable. */
export function settle(judged: readonly Verdict[]): Verdict {
  const [first, second, third] = judged;
  return first !== undefined && first === second ? first : (third ?? 'debatable');
}

/** Validates a parsed triage file and throws a {@link TriageError} listing every problem at once. */
export function parseTriage(raw: unknown): readonly TriageEntry[] {
  const list = (raw as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(list)) throw new TriageError(['the file must be { "entries": [...] }']);
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const [index, item] of (list as unknown[]).entries()) {
    const value = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const key = typeof value.key === 'string' ? value.key : '';
    const label = `entries[${index}]${key === '' ? '' : ` (${key})`}`;
    if (!/^[0-9a-f]{16}$/u.test(key)) problems.push(`${label}: "key" must be a finding key, as \`sample\` prints it`);
    else if (keys.has(key)) problems.push(`${label}: judged twice`);
    keys.add(key);
    for (const field of ['project', 'rule', 'path', 'reason']) {
      const text = value[field];
      if (typeof text !== 'string' || text.trim() === '') problems.push(`${label}: "${field}" must not be empty`);
    }
    if (typeof value.commit !== 'string' || !isCommitSha(value.commit)) problems.push(`${label}: "commit" must be the full commit the finding was judged at`);
    if (!Number.isInteger(value.line) || (value.line as number) < 1) problems.push(`${label}: "line" must be a line number`);
    if (value.reviewer !== 'agent') problems.push(`${label}: "reviewer" must be "agent"`);
    const { judged, verdict } = value;
    if (!Array.isArray(judged) || judged.length < 2 || judged.length > 3 || !judged.every(isVerdict)) {
      problems.push(`${label}: "judged" must hold two or three of ${Object.keys(VERDICTS).join(', ')}`);
    } else if (verdict !== settle(judged)) {
      problems.push(`${label}: "verdict" must be ${settle(judged)}, which is what ${judged.join(', ')} add up to`);
    }
  }
  if (problems.length > 0) throw new TriageError(problems);
  return list as TriageEntry[];
}

export function readTriage(path: string): readonly TriageEntry[] {
  return existsSync(path) ? parseTriage(JSON.parse(readFileSync(path, 'utf8'))) : [];
}

export interface VerdictCounts {
  readonly true: number;
  readonly falseAlarm: number;
  readonly debatable: number;
  /** `true` plus `falseAlarm`: what precision is computed over. */
  readonly decided: number;
  /** True findings over decided ones, or null with none decided. */
  readonly precision: number | null;
}

export function countVerdicts(entries: readonly Pick<TriageEntry, 'verdict'>[]): VerdictCounts {
  const of = (verdict: Verdict): number => entries.filter((e) => e.verdict === verdict).length;
  const decided = of('true') + of('false-alarm');
  return {
    true: of('true'),
    falseAlarm: of('false-alarm'),
    debatable: of('debatable'),
    decided,
    precision: decided === 0 ? null : Math.round((of('true') / decided) * 10_000) / 10_000,
  };
}

/** Below this share of true findings a rule gets an issue. */
export const PRECISION_FLOOR = 0.8;
/** From this many decided findings on, precision alone decides. */
export const ENOUGH_DECIDED = 10;
/** With fewer decided, this many false alarms are needed as well. */
export const FEW_FALSE_ALARMS = 3;

/** Whether a rule is noisy enough on real code to get an issue. */
export function needsIssue(counts: VerdictCounts): boolean {
  if (counts.precision === null || counts.decided === 0) return false;
  // Compared as counts: the stored precision is rounded.
  if (counts.true / counts.decided >= PRECISION_FLOOR) return false;
  return counts.decided >= ENOUGH_DECIDED || counts.falseAlarm >= FEW_FALSE_ALARMS;
}
