/**
 * Holds a precision run to the committed record and the verdicts.
 *
 * Blockers fail `--check` and stop `--update` unless `--allow-regressions` is
 * passed; a difference that is no blocker only makes the record out of date.
 * An unknown finding is not a regression by itself, nobody has judged it, but
 * a rule that gains more than a handful has changed what it reports, and that
 * should be looked at before it is recorded.
 *
 * A rule in a `recommended` preset also has to be precise enough, whatever the
 * record said before, and one that joins a preset needs findings somebody judged.
 */
import { locations, resultOf, serialize, type Location, type PrecisionRecord } from './baseline';
import type { ProjectFailure } from './fetch';
import type { FilesResult, ProjectResult } from './lint';
import type { PrecisionProject } from './manifest';
import { sampleRule } from './sample';
import { ENOUGH_DECIDED, needsIssue, PRECISION_FLOOR, type TriageEntry } from './triage';

/** New findings without a verdict a rule may gain, over all projects, before it blocks. */
export const UNTRIAGED_TOLERANCE = 5;
/** Projects a run may fail to fetch and still vouch for the rest. */
export const UNFETCHED_TOLERANCE = 1;

export interface PrecisionComparison {
  readonly blockers: readonly string[];
  readonly gained: readonly Location[];
  readonly lost: readonly Location[];
  /** Projects not fetched this run whose recorded values stand. */
  readonly carried: readonly string[];
  /** Verdicts whose key no reported finding has: the finding is gone, or the key is mistyped. */
  readonly unmatched: readonly TriageEntry[];
  readonly upToDate: boolean;
}

export interface ComparisonInput {
  readonly projects: readonly PrecisionProject[];
  readonly results: readonly ProjectResult[];
  readonly unfetched: readonly ProjectFailure[];
  readonly triage: readonly TriageEntry[];
  readonly committed: PrecisionRecord | null;
  readonly current: PrecisionRecord;
}

function place(location: Location): string {
  return `${location.rule} at ${location.project}/${location.path}:${location.line}`;
}

function unfetchedBlockers({ unfetched, committed, current }: ComparisonInput): string[] {
  const names = unfetched.map((f) => `${f.repo} (${f.reason})`);
  return [
    ...(names.length > UNFETCHED_TOLERANCE ? [`${names.length} projects could not be fetched, more than the ${UNFETCHED_TOLERANCE} a flaky download may cost: ${names.join(', ')}`] : []),
    ...unfetched
      .filter((f) => committed === null || current.baseline.projects[f.repo] === undefined)
      .map((f) => `${f.repo} could not be fetched and has no recorded values at this commit to keep (${f.reason})`),
  ];
}

/** Fetched projects the container handed no result back for: without this, their recorded values would pass as measured. */
function unlintedBlockers({ projects, results, unfetched }: ComparisonInput): string[] {
  return projects
    .filter((project) => resultOf(results, project) === undefined && !unfetched.some((f) => f.repo === project.repo))
    .map(({ repo, commit }) => `${repo} was fetched but has no lint result at ${commit}`);
}

export function crashLines(results: readonly FilesResult[]): string[] {
  return results.flatMap((r) => r.crashes.map((c) => `crash: ${c.rule} threw on ${r.repo}/${c.path}: ${c.message}`));
}

/** The files that do not parse and are not among the ones known not to. */
export function newParseFailures(results: readonly FilesResult[], known: (result: FilesResult) => readonly string[]): string[] {
  return results.flatMap((r) => {
    const expected = known(r);
    return r.parseFailures.filter((p) => !expected.includes(p.path)).map((p) => `parse failure: ${r.repo}/${p.path}: ${p.message}`);
  });
}

/** Says that a project has fewer files to lint than it had at the same commit; empty when it has not. */
export function fewerFilesLines(repo: string, before: number, now: number): string[] {
  return now < before ? [`fewer files linted: ${repo} had ${before}, now ${now}, at the same commit`] : [];
}

/** What a run linted less of than the record says it should have. */
function coverageBlockers({ results, committed, current }: ComparisonInput): string[] {
  const recorded = committed?.baseline.projects ?? {};
  // A project the record does not hold yet has no parse failures to compare with; recording it writes them down.
  const unparsed = newParseFailures(results.filter((r) => recorded[r.repo] !== undefined), (r) => recorded[r.repo]?.parseFailures ?? []);
  const dropped = Object.keys(recorded)
    .filter((repo) => current.baseline.projects[repo] === undefined)
    .map((repo) => `project dropped: ${repo}`);
  const shrunk = results.flatMap((r) => {
    const before = recorded[r.repo];
    return before !== undefined && before.commit === r.commit ? fewerFilesLines(r.repo, before.files, r.files) : [];
  });
  return [...crashLines(results), ...unparsed, ...dropped, ...shrunk];
}

/** Measured rules that do not belong in `recommended` as they are: too many false alarms, or not judged enough to say. */
function presetBlockers({ committed, current }: ComparisonInput): string[] {
  return Object.entries(current.baseline.rules).flatMap(([rule, r]) => {
    if (needsIssue(r)) {
      const share = Math.floor((r.true / r.decided) * 100);
      return [`${rule} is in \`recommended\` with a precision of ${share}% (${r.true} of ${r.decided} decided findings are true), under ${PRECISION_FLOOR * 100}%`];
    }
    if (committed === null || committed.baseline.rules[rule] !== undefined) return [];
    const judged = r.decided + r.debatable;
    // Findings in few projects give a small sample, and nobody is asked to judge more than that.
    const needed = Math.min(ENOUGH_DECIDED, sampleRule(locations(current.findings).filter((l) => l.rule === rule)).length);
    return judged < needed ? [`${rule} joined \`recommended\` with ${judged} of its ${r.findings} findings judged, and needs ${needed}`] : [];
  });
}

export function comparePrecision(input: ComparisonInput): PrecisionComparison {
  const { committed, current, triage } = input;
  const carried = input.unfetched.map((f) => f.repo).filter((repo) => current.baseline.projects[repo] !== undefined);
  const before = committed === null ? [] : locations(committed.findings);
  const now = locations(current.findings);
  const beforeKeys = new Set(before.map((l) => l.key));
  const nowKeys = new Set(now.map((l) => l.key));
  const gained = now.filter((l) => !beforeKeys.has(l.key));
  const lost = before.filter((l) => !nowKeys.has(l.key));
  const verdicts = new Map(triage.map((entry) => [entry.key, entry.verdict]));

  const places = new Map(now.map((l) => [l.key, l]));
  const misplaced = triage.flatMap((entry) => {
    const found = places.get(entry.key);
    if (found === undefined) return [];
    // A line number holds for one commit; a verdict from an earlier one may have moved with its code.
    const sameLine = found.line === entry.line || current.baseline.projects[found.project]?.commit !== entry.commit;
    return found.project === entry.project && found.rule === entry.rule && found.path === entry.path && sameLine
      ? []
      : [`verdict ${entry.key} names ${place(entry)}, but the finding is ${place(found)}`];
  });

  const lostTrue = lost.filter((l) => verdicts.get(l.key) === 'true').map((l) => `true finding lost: ${place(l)}`);
  // A rule that joins `recommended` is judged first, so its false alarms are new to the record, not back; the floor weighs them.
  const returned = gained
    .filter((l) => committed?.baseline.rules[l.rule] !== undefined && verdicts.get(l.key) === 'false-alarm')
    .map((l) => `false alarm returned: ${place(l)}`);
  // Only where the same rule ran on the same code before: a new project, a moved commit or a rule
  // that has just joined `recommended` brings findings without anything having changed its mind.
  const comparable = gained.filter(
    (l) =>
      !verdicts.has(l.key) &&
      committed?.baseline.rules[l.rule] !== undefined &&
      committed.baseline.projects[l.project]?.commit === current.baseline.projects[l.project]?.commit,
  );
  const untriaged = Object.keys(current.baseline.rules).flatMap((rule) => {
    const count = comparable.filter((l) => l.rule === rule).length;
    return count > UNTRIAGED_TOLERANCE ? [`${rule} gained ${count} findings nobody has judged, more than ${UNTRIAGED_TOLERANCE}`] : [];
  });
  return {
    blockers: [...unfetchedBlockers(input), ...unlintedBlockers(input), ...coverageBlockers(input), ...misplaced, ...lostTrue, ...returned, ...untriaged, ...presetBlockers(input)],
    gained,
    lost,
    carried,
    unmatched: triage.filter((entry) => !nowKeys.has(entry.key)),
    upToDate:
      committed !== null &&
      serialize(committed.baseline) === serialize(current.baseline) &&
      serialize(committed.findings) === serialize(current.findings),
  };
}

export interface PrecisionMode {
  readonly check: boolean;
  readonly update: boolean;
  readonly allowRegressions: boolean;
}

export interface PrecisionVerdict {
  /** False when the command must exit 1. */
  readonly ok: boolean;
  /** Whether `--update` may write the record. */
  readonly write: boolean;
  readonly lines: readonly string[];
}

/** A list cut at 20 lines; the full one is in the report. */
function listed(label: string, items: readonly Location[]): string[] {
  const limit = 20;
  const lines = items.slice(0, limit).map((l) => `  ${label} ${place(l)}`);
  return items.length > limit ? [...lines, `  ... and ${items.length - limit} more ${label} (see bench/out/precision/report.md)`] : lines;
}

/** What to print, whether to exit 1 and whether to write. A plain run prints the same and exits 0. */
export function judgePrecision(comparison: PrecisionComparison, mode: PrecisionMode): PrecisionVerdict {
  const { blockers, gained, lost, carried, unmatched } = comparison;
  const indented = blockers.map((b) => `  ${b}`);
  const changes = [...listed('gained', gained), ...listed('lost', lost)];
  const orphans =
    unmatched.length === 0
      ? []
      : [
          `${unmatched.length} verdict(s) match no reported finding, because it is gone or because the key is wrong. They count for nothing:`,
          ...listed('unmatched verdict', unmatched.map((entry) => ({ ...entry, rule: `${entry.key} ${entry.rule}` }))),
        ];
  if (mode.update) {
    if (blockers.length > 0 && !mode.allowRegressions) {
      return {
        ok: false,
        write: false,
        lines: [`Refusing to update: ${blockers.length} problem(s) would be recorded.`, ...indented, 'Fix them, or pass --allow-regressions to record them on purpose.', ...orphans],
      };
    }
    const recorded = blockers.length === 0 ? [] : [`Recording ${blockers.length} problem(s) on purpose (--allow-regressions):`, ...indented];
    return { ok: true, write: true, lines: [...recorded, ...changes, ...orphans] };
  }
  if (blockers.length > 0) {
    return { ok: !mode.check, write: false, lines: [`Precision ratchet failed: ${blockers.length} problem(s).`, ...indented, ...orphans] };
  }
  if (!comparison.upToDate) {
    return {
      ok: !mode.check,
      write: false,
      lines: [
        'bench/precision/baseline.json or findings.json is out of date (no regressions).',
        ...changes,
        'Run `bun run bench:precision --update` and commit both files.',
        ...orphans,
      ],
    };
  }
  const kept = carried.length === 0 ? '' : ` Not fetched, recorded values kept: ${carried.join(', ')}.`;
  return { ok: true, write: false, lines: [`Precision ratchet: no regressions, record up to date.${kept}`, ...orphans] };
}
