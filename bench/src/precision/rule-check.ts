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
import { selectFile } from './files';
import { lintFiles, type FilesResult } from './lint';
import type { PrecisionProject } from './manifest';
import { crashLines, fewerFilesLines, newParseFailures } from './ratchet';
import type { PrecisionRules } from './rules';
import { sampleRule } from './sample';
import { needsIssue, PRECISION_FLOOR, type TriageEntry, type VerdictCounts } from './triage';

/** Files one process lints before a second one is worth its start. */
const FILES_PER_PROCESS = 400;
export const MAX_PROCESSES = 4;
/** Findings or problems printed per list; all findings are in rule.json. */
const LISTED = 40;
const TEXT_LIMIT = 160;

/** What a check leaves behind (`out/precision/rule.json`), which `sample` reads for a rule the record does not hold. */
export interface RuleCheckRun {
  readonly rules: readonly string[];
  readonly options: readonly unknown[];
  /** Whether every file was linted and nothing went wrong, so no finding is missing. */
  readonly complete: boolean;
  readonly projects: Readonly<Record<string, Pick<ProjectBaseline, 'commit'>>>;
  readonly findings: readonly Location[];
}

/** Whether a check found all of what the rule reports by default, so its findings can be sampled for judging. */
export function canSample(run: RuleCheckRun, rule: string): boolean {
  return run.complete && run.options.length === 0 && run.rules.includes(rule);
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
  const pinned = new Map(projects.map((p) => [p.repo, p]));
  const wanted = new Set(rules);
  const inRecord = (record === null ? [] : locations(record.findings)).filter((l) => wanted.has(l.rule) && record?.baseline.projects[l.project]?.commit === pinned.get(l.project)?.commit);
  const keys = new Set(inRecord.map((l) => l.key));
  const judged = triage.filter((e) => {
    const project = pinned.get(e.project);
    // A verdict outlives its file when the manifest leaves the file out, and then there is nothing to compare it with.
    return wanted.has(e.rule) && project?.commit === e.commit && selectFile(project, e.path, 0, false) === 'source' && !keys.has(e.key);
  });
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

export interface CheckCoverage {
  /** Files that parsed, the only ones a rule ran on. */
  readonly linted: number;
  /** Files that do not parse now and did not when the record was made. */
  readonly knownUnparsed: number;
  /** What hides findings, so the check must fail. */
  readonly problems: readonly string[];
}

/** A project and which of its files a check lints. */
export interface ProjectFiles {
  readonly project: PrecisionProject;
  readonly paths: readonly string[];
}

export interface CoverageInput {
  readonly results: readonly FilesResult[];
  readonly chosen: readonly ProjectFiles[];
  /** Whether every file was chosen, not only the ones with a known finding. */
  readonly full: boolean;
  /** The findings the check compares with ({@link KnownFindings.before}). */
  readonly before: readonly Location[];
  readonly record: PrecisionRecord | null;
}

/** Files the check should have linted, but that are not among the ones the project has in the cache. */
function unlistedFiles({ chosen, full, before, record }: CoverageInput): string[] {
  return chosen.flatMap(({ project: { repo, commit }, paths }) => {
    const listed = new Set(paths);
    const missing = new Set(before.filter((l) => l.project === repo && !listed.has(l.path)).map((l) => l.path));
    const recorded = record?.baseline.projects[repo];
    return [
      ...[...missing].map((path) => `not linted: ${repo}/${path} has a known finding, but is not among the files of the project`),
      ...(full && recorded?.commit === commit ? fewerFilesLines(repo, recorded.files, paths.length) : []),
    ];
  });
}

/** What the check really linted. A file that is left out or does not parse has no findings, which looks like a rule that went quiet. */
export function checkCoverage(input: CoverageInput): CheckCoverage {
  const { results, chosen, record } = input;
  const commits = new Map(chosen.map(({ project }) => [project.repo, project.commit]));
  const unparsed = newParseFailures(results, ({ repo }) => {
    const recorded = record?.baseline.projects[repo];
    return recorded?.commit === commits.get(repo) ? (recorded?.parseFailures ?? []) : [];
  });
  const failures = results.reduce((total, r) => total + r.parseFailures.length, 0);
  const linted = results.reduce((total, r) => total + r.files, 0) - failures;
  return {
    linted,
    knownUnparsed: failures - unparsed.length,
    problems: [...(linted === 0 ? ['no file was linted'] : []), ...unlistedFiles(input), ...crashLines(results), ...unparsed],
  };
}

/** What a failed check prints last. */
export function renderProblems(problems: readonly string[]): string[] {
  const more = problems.length - LISTED;
  return [
    `The check failed: ${problems.length} problem(s), and what the rules would report there is missing above.`,
    ...problems.slice(0, LISTED).map((p) => `  ${p}`),
    ...(more > 0 ? [`  ... and ${more} more`] : []),
  ];
}

function precisionText(counts: VerdictCounts): string {
  return counts.decided === 0 ? 'none decided' : `${counts.true} of ${counts.decided} (${Math.round((counts.true / counts.decided) * 100)}%)`;
}

export interface RuleCheckInput {
  readonly run: RuleCheckRun;
  /** The rules the record holds. */
  readonly recorded: ReadonlySet<string>;
  readonly before: readonly Location[];
  readonly verdicts: Verdicts;
  /** The reported line, ready to print. */
  readonly textOf: (finding: Location) => string;
}

/** How to get the unjudged findings of a rule printed; nothing when `sample` would not show the ones of this check. */
function sampleHint({ rule, now, gone, fresh }: RuleChange, { run, recorded, verdicts }: RuleCheckInput): string[] {
  const pending = sampleRule(now).filter((l) => !verdicts.has(l.key)).length;
  if (pending === 0 || !canSample(run, rule)) return [];
  // `sample` reads a recorded rule from the record, which does not know yet what changed.
  const stale = recorded.has(rule) && gone.length + fresh.length > 0;
  const first = stale ? 'record what changed with bun run bench:precision --update, then ' : '';
  return [`  ${pending} findings of its sample have no verdict: ${first}bun run bench:precision sample --rule ${rule}`];
}

function ruleLines(change: RuleChange, input: RuleCheckInput): string[] {
  const { rule, before, now, stayed, gone, fresh } = change;
  const { verdicts, textOf } = input;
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
  lines.push(...sampleHint(change, input));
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
  return input.run.rules.flatMap((rule) => ruleLines(ruleChange(rule, input.before, input.run.findings), input));
}
