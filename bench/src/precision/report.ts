/** Renders a precision run as Markdown: the job summary and `bench/out/precision/report.md`. */
import { percent } from '../metrics';
import type { Location, PrecisionBaseline, RuleBaseline } from './baseline';
import { judgedCounts, tally, verdictsByKey, type RuleChange, type VerdictChange } from './changes';
import type { ProjectResult } from './lint';
import type { PrecisionProject } from './manifest';
import type { PrecisionComparison } from './ratchet';
import { needsIssue, type TriageEntry } from './triage';

/** Findings listed per section; a job summary has a size limit. */
const LISTED = 200;

export interface ReportInput {
  readonly baseline: PrecisionBaseline;
  readonly projects: readonly PrecisionProject[];
  readonly results: readonly ProjectResult[];
  /** Rule time in milliseconds over the whole run. */
  readonly milliseconds: Readonly<Record<string, number>>;
  readonly triage: readonly TriageEntry[];
  readonly comparison: PrecisionComparison;
  /** What came and went since the record of the branch a pull request merges into; null when there is none to compare with. */
  readonly changes?: readonly RuleChange[] | null;
  /** The verdicts of that branch that were removed or say something else now. */
  readonly verdictChanges?: readonly VerdictChange[];
}

/** How often the first two judges gave the same answer on the findings still reported, as a sentence. */
export function agreement(triage: readonly TriageEntry[]): string {
  if (triage.length === 0) return 'No reported finding has been judged yet, so no rule has a precision.';
  const agreed = triage.filter((entry) => entry.judged[0] === entry.judged[1]).length;
  return `${triage.length} findings were judged by agents, no person reviewed them, and the two judges agreed on ${percent(agreed / triage.length)}.`;
}

/** Text from a linted project or an error, made safe for one line of Markdown. */
function plain(text: string): string {
  return text.replace(/\s+/gu, ' ').replace(/[\\`*_[\]<>|]/gu, '\\$&');
}

function ruleRow(rule: string, r: RuleBaseline, share: string): string {
  return `| \`${rule}\` | ${r.findings} | ${r.production} | ${r.perThousandLines} | ${r.productionPerThousandLines} | ${r.projects} | ${percent(r.precision)} | ${r.decided} | ${r.debatable} | ${r.crashes} | ${share} |`;
}

/** A section title with its count, its lines, and the list cut at {@link LISTED}; nothing when the list is empty. */
function placedSection(title: string, items: readonly Location[], before: (item: Location) => string = () => ''): string[] {
  if (items.length === 0) return [];
  const listed = items.slice(0, LISTED).map((l) => `- ${before(l)}\`${l.rule}\` at ${plain(`${l.project}/${l.path}:${l.line}`)}`);
  return ['', `## ${title} (${items.length})`, '', ...listed, ...(items.length > LISTED ? [`- ... and ${items.length - LISTED} more, in report.json`] : [])];
}

/** What came and went since the base branch, per rule and then by place. */
function changesSection({ changes = null, verdictChanges = [], triage, baseline }: ReportInput): string[] {
  if (changes === null) return [];
  const became = new Map<Location, string>(verdictChanges.map(({ entry, now }) => [entry, `${entry.verdict}, now ${now ?? 'removed'}: `]));
  const rejudged = placedSection('Verdicts removed or changed since the base branch', [...became.keys()], (l) => became.get(l) ?? '');
  if (changes.length === 0) return ['', '## Changes since the base branch', '', 'No rule reports anything more or less.', ...rejudged];
  const verdicts = verdictsByKey(triage);
  const verdict = (l: Location): string => `${verdicts.get(l.key)?.verdict ?? 'not judged'}: `;
  return [
    '', '## Changes since the base branch', '',
    '| Rule | Findings before | Now | Went quiet | New | Precision before | Now |',
    '| --- | ---: | ---: | --- | --- | ---: | ---: |',
    ...changes.map((c) => {
      const left = baseline.rules[c.rule] === undefined ? ' (left `recommended`)' : '';
      return `| \`${c.rule}\`${left} | ${c.before.length} | ${c.now.length} | ${tally(c.gone, verdicts)} | ${tally(c.fresh, verdicts)} | ${percent(judgedCounts(c.before, verdicts).precision)} | ${percent(judgedCounts(c.now, verdicts).precision)} |`;
    }),
    ...rejudged,
    ...placedSection('New since the base branch', changes.flatMap((c) => c.fresh), verdict),
    ...placedSection('Quiet since the base branch', changes.flatMap((c) => c.gone), verdict),
  ];
}

export function renderPrecisionMarkdown(input: ReportInput): string {
  const { baseline, projects, results, milliseconds, triage, comparison } = input;
  const { totals } = baseline;
  const unmatched = new Set(comparison.unmatched);
  const applied = triage.filter((entry) => !unmatched.has(entry));
  const totalTime = Object.values(milliseconds).reduce((sum, ms) => sum + ms, 0);
  const share = (rule: string): string => (totalTime === 0 ? '-' : `${(((milliseconds[rule] ?? 0) / totalTime) * 100).toFixed(1)}%`);
  const byFindings = Object.entries(baseline.rules).sort(([a, x], [b, y]) => y.findings - x.findings || (a < b ? -1 : 1));
  const reported = byFindings.filter(([, r]) => r.findings > 0 || r.crashes > 0);
  const lines: string[] = [
    '# Precision run',
    '',
    `${totals.projects} open-source projects at pinned commits, ${totals.files} files, ${totals.lines} lines (${totals.productionLines} in production code), linted with every plugin's \`recommended\` preset: ${Object.keys(baseline.rules).length} rules, ${totals.findings} findings, ${totals.crashes} rule crashes, ${totals.parseFailures} files that do not parse.`,
    '',
    `Precision is true findings over true findings and false alarms; debatable ones are left out and counted beside it. ${agreement(applied)}`,
    '',
    `Not measured, because \`recommended\` turns none of their rules on: ${baseline.notMeasured.join(', ')}. Rules outside \`recommended\` are not measured either.`,
    ...changesSection(input),
    '',
    '## Rules with findings',
    '',
    '| Rule | Findings | In production code | Per 1,000 lines | Per 1,000 production lines | Projects | Precision | Decided | Debatable | Crashes | Share of rule time |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...reported.map(([rule, r]) => ruleRow(rule, r, share(rule))),
    '',
    `Silent on every project: ${byFindings.filter(([, r]) => r.findings === 0 && r.crashes === 0).map(([rule]) => `\`${rule}\``).join(', ') || 'none'}.`,
  ];
  const noisy = byFindings.filter(([, r]) => needsIssue(r));
  if (applied.length > 0) lines.push('', `Below the precision that asks for an issue: ${noisy.map(([rule]) => `\`${rule}\``).join(', ') || 'none'}.`);

  const slowest = Object.entries(milliseconds).sort(([, a], [, b]) => b - a).slice(0, 10);
  lines.push('', '## Slowest rules', '', '| Rule | Seconds | Share of rule time |', '| --- | ---: | ---: |');
  for (const [rule, ms] of slowest) lines.push(`| \`${rule}\` | ${(ms / 1000).toFixed(2)} | ${share(rule)} |`);
  lines.push('', 'Times depend on the machine and are never compared.');

  lines.push('', '## Projects', '', '| Project | Commit | Licence | Ecosystems | Files | Lines | Findings | Per 1,000 lines | Skipped |', '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |');
  for (const p of projects) {
    const recorded = baseline.projects[p.repo];
    if (recorded === undefined) {
      lines.push(`| ${plain(p.repo)} | ${p.commit.slice(0, 8)} | ${p.license} | ${p.ecosystems.join(', ')} | not fetched | | | | |`);
      continue;
    }
    const findings = Object.values(recorded.rules).reduce((sum, r) => sum + r.findings, 0);
    const skipped = Object.entries(recorded.skipped).map(([reason, count]) => `${count} ${reason}`).join(', ');
    const link = `[${p.commit.slice(0, 8)}](https://github.com/${p.repo}/tree/${p.commit})`;
    lines.push(`| ${plain(p.repo)} | ${link} | ${p.license} | ${p.ecosystems.join(', ')} | ${recorded.files} | ${recorded.lines} | ${findings} | ${((findings / Math.max(recorded.lines, 1)) * 1000).toFixed(2)} | ${skipped || '-'} |`);
  }

  const section = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push('', `## ${title} (${items.length})`, '', ...items);
  };
  section('Rule crashes', results.flatMap((r) => r.crashes.map((c) => `- \`${c.rule}\` on ${plain(`${r.repo}/${c.path}`)}: ${plain(c.message)}`)));
  section('Files that do not parse', results.flatMap((r) => r.parseFailures.map((p) => `- ${plain(`${r.repo}/${p.path}`)}: ${plain(p.message)}`)));
  section('Problems against the committed record', comparison.blockers.map((b) => `- ${plain(b)}`));
  lines.push(...placedSection('Verdicts that match no finding', comparison.unmatched, (l) => `\`${l.key}\` `));
  lines.push(...placedSection('Findings gained since the committed record', comparison.gained));
  lines.push(...placedSection('Findings lost since the committed record', comparison.lost));
  if (comparison.carried.length > 0) lines.push('', `Not fetched this run, recorded values shown: ${comparison.carried.join(', ')}.`);
  return `${lines.join('\n')}\n`;
}
