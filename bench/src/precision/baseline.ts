/**
 * What a precision run records, in two committed files:
 *
 * - `baseline.json`: the counts, per project and per rule;
 * - `findings.json`: where every finding is (`<key>: <path>:<line>`), so the
 *   ratchet can name what came and went, a rule change shows in review as the
 *   lines it adds and removes, and findings can be sampled without linting.
 *
 * Neither holds source text or anything that differs between two runs of the
 * same code: no times, no versions.
 */
import type { SkipCounts } from './fetch';
import { pathClass } from './files';
import type { Finding, ProjectResult } from './lint';
import type { PrecisionProject } from './manifest';
import { countVerdicts, type TriageEntry, type VerdictCounts } from './triage';

export interface FindingCounts {
  readonly findings: number;
  /** Those in production code. */
  readonly production: number;
}

export interface ProjectBaseline {
  readonly commit: string;
  readonly files: number;
  readonly lines: number;
  readonly productionLines: number;
  readonly skipped: SkipCounts;
  /** Paths the parser rejects. */
  readonly parseFailures: readonly string[];
  /** `<rule> <path>` of every rule that threw. */
  readonly crashes: readonly string[];
  readonly rules: Readonly<Record<string, FindingCounts>>;
}

export interface RuleBaseline extends FindingCounts, VerdictCounts {
  /** Findings per 1,000 lines, over all code and over production code. */
  readonly perThousandLines: number;
  readonly productionPerThousandLines: number;
  /** Projects with at least one finding. */
  readonly projects: number;
  readonly crashes: number;
}

export interface PrecisionBaseline {
  readonly totals: FindingCounts & {
    readonly projects: number;
    readonly files: number;
    readonly lines: number;
    readonly productionLines: number;
    readonly parseFailures: number;
    readonly crashes: number;
  };
  /** Plugins whose `recommended` preset turns nothing on. */
  readonly notMeasured: readonly string[];
  readonly projects: Readonly<Record<string, ProjectBaseline>>;
  /** Every measured rule, the ones without a finding included. */
  readonly rules: Readonly<Record<string, RuleBaseline>>;
}

/** Project, rule, key, `<path>:<line>`. */
export type RecordedFindings = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>;

export interface PrecisionRecord {
  readonly baseline: PrecisionBaseline;
  readonly findings: RecordedFindings;
}

/** One finding as `findings.json` holds it. */
export interface Location {
  readonly key: string;
  readonly project: string;
  readonly rule: string;
  readonly path: string;
  readonly line: number;
}

/** Splits a `<path>:<line>` of {@link RecordedFindings}. */
function parsePlace(place: string): Pick<Location, 'path' | 'line'> {
  const colon = place.lastIndexOf(':');
  return { path: place.slice(0, colon), line: Number(place.slice(colon + 1)) };
}

export function locations(findings: RecordedFindings): Location[] {
  return Object.entries(findings).flatMap(([project, rules]) =>
    Object.entries(rules).flatMap(([rule, keys]) =>
      Object.entries(keys).map(([key, place]) => ({ key, project, rule, ...parsePlace(place) })),
    ),
  );
}

function sortedRecord<T>(entries: Iterable<readonly [string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function sum<T>(items: readonly T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0);
}

function perThousand(count: number, lines: number): number {
  return lines === 0 ? 0 : Math.round((count / lines) * 1_000_000) / 1000;
}

function countPaths(places: Readonly<Record<string, string>>): FindingCounts {
  const all = Object.values(places);
  return { findings: all.length, production: all.filter((place) => pathClass(parsePlace(place).path) === 'production').length };
}

/** Rule, key, place: rules by name and places in file order, so a diff reads like the project. */
function findingsOf(result: ProjectResult): Record<string, Record<string, string>> {
  const rules = new Map<string, Finding[]>();
  for (const finding of result.findings) {
    const found = rules.get(finding.rule);
    if (found === undefined) rules.set(finding.rule, [finding]);
    else found.push(finding);
  }
  const order = (a: Finding, b: Finding): number => (a.path === b.path ? a.line - b.line || (a.key < b.key ? -1 : 1) : a.path < b.path ? -1 : 1);
  return sortedRecord([...rules].map(([rule, found]) => [rule, Object.fromEntries(found.sort(order).map((f) => [f.key, `${f.path}:${f.line}`]))] as const));
}

function projectOf(result: ProjectResult, findings: Readonly<Record<string, Readonly<Record<string, string>>>>): ProjectBaseline {
  return {
    commit: result.commit,
    files: result.files,
    lines: result.lines,
    productionLines: result.productionLines,
    skipped: result.skipped,
    parseFailures: result.parseFailures.map((p) => p.path).sort(),
    crashes: result.crashes.map((c) => `${c.rule} ${c.path}`).sort(),
    rules: sortedRecord(Object.entries(findings).map(([rule, places]) => [rule, countPaths(places)] as const)),
  };
}

/** The run's result for a project at the commit the manifest pins, if there is one. */
export function resultOf(results: readonly ProjectResult[], { repo, commit }: Pick<PrecisionProject, 'repo' | 'commit'>): ProjectResult | undefined {
  return results.find((r) => r.repo === repo && r.commit === commit);
}

export interface RecordInput {
  readonly projects: readonly PrecisionProject[];
  /** This run's results; a project that could not be fetched has none. */
  readonly results: readonly ProjectResult[];
  readonly rules: readonly string[];
  readonly notMeasured: readonly string[];
  readonly triage: readonly TriageEntry[];
  readonly committed: PrecisionRecord | null;
}

/**
 * The record of a run. A project that could not be fetched keeps what the
 * committed record says of it at the same commit, and the totals are computed
 * from what is written, so they never describe a run that linted less.
 */
export function buildRecord(input: RecordInput): PrecisionRecord {
  const projects: [string, ProjectBaseline][] = [];
  const findings: [string, Readonly<Record<string, Readonly<Record<string, string>>>>][] = [];
  for (const project of input.projects) {
    const { repo, commit } = project;
    const result = resultOf(input.results, project);
    const recorded = input.committed?.baseline.projects[repo];
    if (result !== undefined) {
      const found = findingsOf(result);
      projects.push([repo, projectOf(result, found)]);
      findings.push([repo, found]);
    } else if (recorded?.commit === commit) {
      projects.push([repo, recorded]);
      findings.push([repo, input.committed?.findings[repo] ?? {}]);
    }
  }
  const all = projects.map(([, project]) => project);
  const lines = sum(all, (p) => p.lines);
  const productionLines = sum(all, (p) => p.productionLines);
  const recorded = sortedRecord(findings);
  const ruleOf = new Map(locations(recorded).map((l) => [l.key, l.rule]));
  const rules = input.rules.map((rule): [string, RuleBaseline] => {
    const counts = all.map((p) => p.rules[rule]).filter((c) => c !== undefined);
    const total = sum(counts, (c) => c.findings);
    const production = sum(counts, (c) => c.production);
    return [
      rule,
      {
        findings: total,
        production,
        perThousandLines: perThousand(total, lines),
        productionPerThousandLines: perThousand(production, productionLines),
        projects: counts.length,
        crashes: sum(all, (p) => p.crashes.filter((crash) => crash.startsWith(`${rule} `)).length),
        // A verdict on a finding that is no longer reported says nothing about the rule as it is.
        ...countVerdicts(input.triage.filter((entry) => ruleOf.get(entry.key) === rule)),
      },
    ];
  });
  return {
    baseline: {
      totals: {
        projects: all.length,
        files: sum(all, (p) => p.files),
        lines,
        productionLines,
        findings: sum(rules, ([, r]) => r.findings),
        production: sum(rules, ([, r]) => r.production),
        parseFailures: sum(all, (p) => p.parseFailures.length),
        crashes: sum(all, (p) => p.crashes.length),
      },
      notMeasured: input.notMeasured,
      projects: sortedRecord(projects),
      rules: sortedRecord(rules),
    },
    findings: recorded,
  };
}

/** The file text of either half of a record. */
export function serialize(half: PrecisionBaseline | RecordedFindings): string {
  return `${JSON.stringify(half, null, 2)}\n`;
}
