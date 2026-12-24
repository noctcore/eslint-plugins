/**
 * The fast check of a few rules (`bench:precision rule`): lints the fetched
 * projects on this machine, without the container, and says what changed
 * against the committed record and the verdicts.
 *
 * It uses the run's own parts (selection, parser, keys, verdicts), so it
 * reports what the container would. The container is still what writes the
 * record: see "Safety" in bench/README.md for what this check may do.
 */
import { locations, type Location, type PrecisionRecord, type ProjectBaseline } from './baseline';
import { judgedCounts, ruleChange, tally, withVerdict, type RuleChange, type Verdicts } from './changes';
import { lintFiles, type FilesResult } from './lint';
import type { PrecisionProject } from './manifest';
import type { PrecisionRules } from './rules';
import { sampleRule } from './sample';
import { needsIssue, PRECISION_FLOOR, type TriageEntry, type VerdictCounts } from './triage';

/** Files one process lints before a second one is worth its start. */
const FILES_PER_PROCESS = 400;
export const MAX_PROCESSES = 4;
/** Findings printed per list; all of them are in rule.json. */
const LISTED = 40;
const TEXT_LIMIT = 160;

/** What a check leaves behind (`out/precision/rule.json`), which `sample` reads for a rule the record does not hold. */
export interface RuleCheckRun {
  readonly rules: readonly string[];
  readonly options: readonly unknown[];
  /** Whether every file was linted. */
  readonly full: boolean;
  readonly projects: Readonly<Record<string, Pick<ProjectBaseline, 'commit'>>>;
  readonly findings: readonly Location[];
}

/** Whether a check found all of what the rule reports by default, so its findings can be sampled for judging. */
export function canSample(run: RuleCheckRun, rule: string): boolean {
  return run.full && run.options.length === 0 && run.rules.includes(rule);
}

export interface KnownFindings {
  /** What the check compares with: the record, or for a rule it does not hold, the judged findings. */
  readonly before: readonly Location[];
  /** Every place the record or a verdict names. */
  readonly places: readonly Location[];
  /** Rules neither says anything about, so only linting every file does. */
  readonly unknown: readonly string[];
}

/** What is known of the rules at the commits the manifest pins. */
export function knownFindings(rules: readonly string[], projects: readonly PrecisionProject[], record: PrecisionRecord | null, triage: readonly TriageEntry[]): KnownFindings {
  const commits = new Map(projects.map((p) => [p.repo, p.commit]));
  const wanted = new Set(rules);
  const inRecord = (record === null ? [] : locations(record.findings)).filter((l) => wanted.has(l.rule) && record?.baseline.projects[l.project]?.commit === commits.get(l.project));
  const keys = new Set(inRecord.map((l) => l.key));
  const judged = triage.filter((e) => wanted.has(e.rule) && e.commit === commits.get(e.project) && !keys.has(e.key));
  const places = [...inRecord, ...judged];
  return {
    // A verdict on a finding a recorded rule no longer has is of an earlier version of the rule.
    before: [...inRecord, ...judged.filter((e) => record?.baseline.rules[e.rule] === undefined)],
    places,
    unknown: rules.filter((rule) => !places.some((l) => l.rule === rule)),
  };
}

/** Files of one unpacked project. */
export interface FileTask {
  readonly repo: string;
  readonly cwd: string;
  readonly paths: readonly string[];
}

/** How many processes to lint this many files with. */
export function processesFor(files: number, cores: number): number {
  return Math.max(1, Math.min(MAX_PROCESSES, cores - 1, Math.ceil(files / FILES_PER_PROCESS)));
}

/** Deals the files out one by one, so a big project or a slow folder is shared. */
export function dealFiles(tasks: readonly FileTask[], hands: number): FileTask[][] {
  let next = 0;
  const dealt = tasks.map((task) => {
    const piles = Array.from({ length: hands }, (): string[] => []);
    for (const path of task.paths) piles[next++ % hands]?.push(path);
    return piles.map((paths) => ({ ...task, paths }));
  });
  return Array.from({ length: hands }, (_, hand) => dealt.flatMap((piles) => piles[hand] ?? []).filter((task) => task.paths.length > 0));
}

export function lintTasks(tasks: readonly FileTask[], rules: PrecisionRules): FilesResult[] {
  return tasks.map((task) => lintFiles(task.repo, task.cwd, task.paths, rules));
}

/** The findings of every process, in the order of the projects and their files. */
export function findingsOfResults(results: readonly FilesResult[]): Location[] {
  return results
    .flatMap((r) => r.findings.map(({ key, rule, path, line }) => ({ key, project: r.repo, rule, path, line })))
    .sort((a, b) => (a.project === b.project ? (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1) : a.project < b.project ? -1 : 1));
}

function precisionText(counts: VerdictCounts): string {
  return counts.decided === 0 ? 'none decided' : `${counts.true} of ${counts.decided} (${Math.round((counts.true / counts.decided) * 100)}%)`;
}

export interface RuleCheckInput {
  readonly rules: readonly string[];
  readonly full: boolean;
  readonly before: readonly Location[];
  readonly now: readonly Location[];
  readonly verdicts: Verdicts;
  /** The reported line, ready to print. */
  readonly textOf: (finding: Location) => string;
}

function ruleLines(change: RuleChange, { full, verdicts, textOf }: RuleCheckInput): string[] {
  const { rule, before, now, stayed, gone, fresh } = change;
  const counts = judgedCounts(now, verdicts);
  const lines = [
    '',
    `${rule}: ${before.length} before, ${now.length} now`,
    `  stayed      ${tally(stayed, verdicts)}`,
    `  went quiet  ${tally(gone, verdicts)}`,
    `  new         ${tally(fresh, verdicts)}`,
    `  precision   ${precisionText(counts)}, before ${precisionText(judgedCounts(before, verdicts))}`,
  ];
  if (needsIssue(counts)) lines.push(`  Under the ${PRECISION_FLOOR * 100}% a rule in \`recommended\` needs.`);
  if (full) {
    const pending = sampleRule(now).filter((l) => !verdicts.has(l.key)).length;
    if (pending > 0) lines.push(`  ${pending} findings of its sample have no verdict: bun run bench:precision sample --rule ${rule}`);
  }
  const list = (title: string, items: readonly Location[]): void => {
    if (items.length === 0) return;
    lines.push(`  ${title} (${items.length}):`);
    for (const l of items.slice(0, LISTED)) {
      lines.push(`    ${l.key} ${l.project}/${l.path}:${l.line}  ${textOf(l).trim().slice(0, TEXT_LIMIT)}`);
      const entry = verdicts.get(l.key);
      if (entry !== undefined) lines.push(`      ${entry.verdict}: ${entry.reason}`);
    }
    if (items.length > LISTED) lines.push(`    ... and ${items.length - LISTED} more`);
  };
  list('True findings that went quiet', withVerdict(gone, verdicts, 'true'));
  list('Findings nobody judged that went quiet', withVerdict(gone, verdicts, null));
  list('New findings', fresh);
  list('False alarms that stayed', withVerdict(stayed, verdicts, 'false-alarm'));
  return lines;
}

/** What the check prints, line by line. */
export function renderRuleCheck(input: RuleCheckInput): string[] {
  return input.rules.flatMap((rule) => ruleLines(ruleChange(rule, input.before, input.now), input));
}
