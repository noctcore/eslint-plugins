/** What a rule reports now next to what it reported before, sorted by verdict, and the verdicts that did not stay the same. */
import { locations, type Location, type RecordedFindings } from './baseline';
import { countVerdicts, VERDICTS, type TriageEntry, type Verdict, type VerdictCounts } from './triage';

export type Verdicts = ReadonlyMap<string, TriageEntry>;

export interface RuleChange {
  readonly rule: string;
  readonly before: readonly Location[];
  readonly now: readonly Location[];
  readonly stayed: readonly Location[];
  readonly gone: readonly Location[];
  readonly fresh: readonly Location[];
}

export function verdictsByKey(triage: readonly TriageEntry[]): Verdicts {
  return new Map(triage.map((entry) => [entry.key, entry]));
}

export function ruleChange(rule: string, before: readonly Location[], now: readonly Location[]): RuleChange {
  const [was, is] = [before, now].map((all) => all.filter((l) => l.rule === rule)) as [Location[], Location[]];
  const wasKeys = new Set(was.map((l) => l.key));
  const isKeys = new Set(is.map((l) => l.key));
  return {
    rule,
    before: was,
    now: is,
    stayed: is.filter((l) => wasKeys.has(l.key)),
    gone: was.filter((l) => !isKeys.has(l.key)),
    fresh: is.filter((l) => !wasKeys.has(l.key)),
  };
}

/** The rules that report something else than in another record, by name. */
export function changedRules(before: RecordedFindings, now: RecordedFindings): RuleChange[] {
  const [was, is] = [locations(before), locations(now)];
  return [...new Set([...was, ...is].map((l) => l.rule))]
    .sort()
    .map((rule) => ruleChange(rule, was, is))
    .filter((change) => change.gone.length > 0 || change.fresh.length > 0);
}

/** A verdict of another record, and what it says now: null when it was removed. */
export interface VerdictChange {
  readonly entry: TriageEntry;
  readonly now: Verdict | null;
}

/** Precision also moves when a verdict is removed or turned around. New verdicts are no change here. */
export function changedVerdicts(before: readonly TriageEntry[], now: readonly TriageEntry[]): VerdictChange[] {
  const verdicts = verdictsByKey(now);
  return before.map((entry) => ({ entry, now: verdicts.get(entry.key)?.verdict ?? null })).filter((change) => change.now !== change.entry.verdict);
}

export function withVerdict(items: readonly Location[], verdicts: Verdicts, verdict: Verdict | null): Location[] {
  return items.filter((l) => (verdicts.get(l.key)?.verdict ?? null) === verdict);
}

/** What the judged ones among these findings say about the rule. */
export function judgedCounts(items: readonly Location[], verdicts: Verdicts): VerdictCounts {
  return countVerdicts(items.flatMap((l) => verdicts.get(l.key) ?? []));
}

/** `3 (1 true, 2 not judged)`, or `0`. */
export function tally(items: readonly Location[], verdicts: Verdicts): string {
  const parts = [...(Object.keys(VERDICTS) as Verdict[]), null].flatMap((verdict) => {
    const count = withVerdict(items, verdicts, verdict).length;
    return count === 0 ? [] : [`${count} ${verdict ?? 'not judged'}`];
  });
  return parts.length === 0 ? '0' : `${items.length} (${parts.join(', ')})`;
}
