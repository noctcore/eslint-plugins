/** Renders the comparison: `report.md` for a reader, `report.json` with the same numbers and the same list. */
import { signedPercent } from '../metrics';
import { NEAR_LINES, SETS, type CompareCase, type MissingInput, type SetId } from './cases';
import { CLASSES } from './classes';
import type { CompareInputs } from './inputs';
import { findDisagreements, KINDS, scoreTool, tabulate, type Cell, type Disagreement, type Kind, type Row, type Scored, type TriagedDisagreement } from './score';
import { COLUMNS, type ColumnId, type StoredResult, type ToolResult } from './tools';

export interface ComparisonReport {
  readonly tools: readonly Omit<ToolResult, 'findings'>[];
  /** Columns with no result: the tool did not run. */
  readonly absent: readonly ColumnId[];
  /** Columns whose result is of other sources than this report's, so it is not scored: a file the tool never saw would count as silence. */
  readonly refused: readonly ColumnId[];
  /** Cases per input set. */
  readonly cases: Readonly<Partial<Record<SetId, number>>>;
  readonly missing: readonly MissingInput[];
  readonly rows: readonly Row[];
  readonly disagreements: readonly Disagreement[];
  readonly amongOthers: number;
  /** Disagreements left out of the list because they were looked at. */
  readonly triaged: number;
  /** Triage entries that match no disagreement of this run. */
  readonly settled: readonly string[];
}

export function buildReport(
  cases: readonly CompareCase[],
  missing: readonly MissingInput[],
  stored: readonly StoredResult[],
  /** The digest of the sources the cases were made from. */
  sources: string,
  triage: readonly TriagedDisagreement[],
): ComparisonReport {
  const results = stored.filter((result) => result.sources === sources);
  const refused = stored.filter((result) => result.sources !== sources).map((result) => result.column);
  const scored = new Map<ColumnId, Scored>(results.map((result) => [result.column, scoreTool(result, cases)]));
  const { listed, amongOthers } = findDisagreements(cases, scored);
  const known = new Set(triage.map((entry) => entry.id));
  const found = new Set(listed.map((d) => d.id));
  const counts: Partial<Record<SetId, number>> = {};
  for (const c of cases) counts[c.set] = (counts[c.set] ?? 0) + 1;
  return {
    tools: results.map(({ findings: _findings, sources: _sources, ...tool }) => tool),
    absent: COLUMNS.map((column) => column.id).filter((id) => !scored.has(id) && !refused.includes(id)),
    refused,
    cases: counts,
    missing,
    rows: tabulate(cases, scored),
    disagreements: listed.filter((d) => !known.has(d.id)),
    amongOthers,
    triaged: listed.filter((d) => known.has(d.id)).length,
    settled: triage.map((entry) => entry.id).filter((id) => !found.has(id)),
  };
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)];
}

function renderCell(set: SetId, cell: Cell | null | undefined): string {
  if (cell === null || cell === undefined) return '-';
  if (set === 'codeql') return `${cell.tp} of ${cell.tp + cell.fn}, ${cell.unlabelled} other`;
  return `${cell.tp} / ${cell.fn} / ${cell.fp} / ${cell.tn}, ${signedPercent(cell.j)}`;
}

function setNotes(inputs: CompareInputs): Readonly<Record<SetId, string>> {
  const { benchproctor, codeqlTests } = inputs;
  return {
    corpus:
      'We wrote these cases, and our rules were changed until they handled most of them. That favours our columns: read this table as a regression record, not as a contest. The Benchmark page scores the same corpus with the options a project would set; here our rules run with their defaults. Each file is one case, and a finding of the class counts wherever it starts in it, for every tool: in a vulnerable file it finds the flaw, in the safe twin it is a false alarm. The twins have the same shape, so a tool that reports the shape and not the flaw gains nothing in J.',
    advisories:
      'Published npm vulnerabilities: the code before the fix holds the flaw, the code after it does not. Only a finding near the fix counts, for every tool. "In scope" was decided by reading each fix, for a rule that sees one file. Every tool gets only the files the fix touched, so CodeQL cannot follow a value through the rest of the package as it would in a real scan. Many of these packages are libraries, where the bad value is a parameter of an exported function: a tool that looks for a request as the source has nothing to start from.',
    'advisories-out': 'The same, for flaws that a rule reading one file cannot see in principle, for example because the value arrives through another file.',
    'advisories-restricted':
      "GitHub reports no OSI-approved licence for these repositories, and CodeQL's terms allow it on code under such a licence only. They are kept apart, in scope or not, so that every other table holds the same cases for every tool, but for a file that a tool did not read (see \"Not compared\").",
    benchproctor: `[${benchproctor.repo}](https://github.com/${benchproctor.repo}/tree/${benchproctor.commit}) release ${benchproctor.release}, ${benchproctor.license}: generated Express, Koa and NestJS handlers of the six classes our rules cover, as many safe as vulnerable. Not our cases. One finding of the class anywhere in the file counts, as in its own scorer. Its authors say a release holds no case with an ineffective safeguard, so a tool that trusts any safeguard loses nothing here.`,
    codeql: `[${codeqlTests.repo}](https://github.com/${codeqlTests.repo}/tree/${codeqlTests.commit}/${codeqlTests.root}), ${codeqlTests.license}: the files CodeQL's authors test their queries with, so CodeQL is at home here. They mark flaws only, with no safe twins, so there is no J. A finding counts for the nearest mark, if it starts at most ${NEAR_LINES} lines from it, for every tool: the files hold unmarked flaws too. "Other" counts findings near no mark; some of those are right.`,
  };
}

const KIND_ORDER = Object.keys(KINDS) as Kind[];

function renderDisagreement(d: Disagreement): string {
  const says = (reported: boolean): string => (reported ? 'reports' : 'silent');
  const others = COLUMNS.flatMap(({ id, title }) => {
    const reported = d.others[id];
    return reported === undefined ? [] : [`${title} ${says(reported)}`];
  });
  return `- \`${d.id.slice(0, d.id.lastIndexOf('#'))}\` (${d.flaw ? 'flaw' : 'safe'}): noctcore ${says(d.ours)}, ${others.join(', ')}`;
}

function renderTools(report: ComparisonReport): string[] {
  return table(
    ['Tool', 'Version', 'Setup', 'Rules run', 'Files read', 'Files not (wholly) parsed', 'Files with a rule cut short'],
    COLUMNS.map(({ id, title }) => {
      const tool = report.tools.find((t) => t.column === id);
      if (tool === undefined) return [title, report.refused.includes(id) ? '**ran on other sources, not scored**' : '**did not run**', '-', '-', '-', '-', '-'];
      return [title, tool.version, tool.setup, String(tool.rules), String(tool.filesRead), String(tool.unparsed.length), String(tool.unfinished.length)];
    }),
  );
}

function renderSet(set: (typeof SETS)[number], report: ComparisonReport, note: string): string[] {
  const rows = report.rows.filter((row) => row.set === set.id);
  const heading = ['', `## ${set.title}`, '', note, ''];
  if (rows.length === 0) return [...heading, 'No case could be made: see "Not compared".'];
  return [
    ...heading,
    set.id === 'codeql'
      ? 'Each cell: marked lines reported, then other findings of the class.'
      : 'Each cell: flaws reported / flaws missed / safe cases reported / safe cases left alone, then J (detection minus false alarms; 0% is no better than chance).',
    '',
    ...table(
      ['Class', ...COLUMNS.map((column) => column.title)],
      rows.map((row) => [CLASSES.find((c) => c.id === row.classId)?.title ?? row.classId, ...COLUMNS.map((column) => renderCell(set.id, row.cells[column.id]))]),
    ),
  ];
}

function renderDisagreements(report: ComparisonReport): string[] {
  const byKind = KIND_ORDER.map((kind) => ({ kind, list: report.disagreements.filter((d) => d.kind === kind) }));
  return [
    '',
    '## Disagreements',
    '',
    `${report.disagreements.length} to look at. ${report.triaged} more were looked at before (\`bench/compare/triage.json\`). In another ${report.amongOthers} cases our answer matches the label and the other tools differ from each other.`,
    '',
    ...table(['Kind', 'Meaning', 'Cases'], byKind.map(({ kind, list }) => [kind, KINDS[kind], String(list.length)])),
    ...byKind.flatMap(({ kind, list }) =>
      list.length === 0 ? [] : ['', `<details><summary>${kind}: ${list.length}</summary>`, '', ...list.map(renderDisagreement), '', '</details>'],
    ),
    ...(report.settled.length === 0
      ? []
      : ['', 'Entries of `bench/compare/triage.json` that match no disagreement of this run:', '', ...report.settled.map((id) => `- \`${id}\``)]),
  ];
}

const named = (files: readonly string[]): string => files.map((file) => `\`${file}\``).join(', ');

function renderLeftOut(report: ComparisonReport): string[] {
  const lines = ['', '## Not compared', ''];
  if (report.missing.length === 0) lines.push('Every pinned input was fetched and laid out for the tools.');
  else lines.push(...report.missing.map((m) => `- \`${m.input}\`: ${m.reason}`));
  for (const { id, title } of COLUMNS) {
    const tool = report.tools.find((t) => t.column === id);
    if (tool === undefined) continue;
    if (tool.unread.length > 0) {
      lines.push('', `${title} was given these files and did not read them, so the cases in them are not scored for it: ${named(tool.unread)}.`);
    }
    if (tool.unparsed.length > 0) {
      lines.push('', `${title} did not (wholly) parse these files. The cases in them are still scored, so a silence there may come from the parse error: ${named(tool.unparsed)}.`);
    }
    if (tool.unfinished.length > 0) {
      lines.push('', `${title} stopped at least one rule early, at a limit or on an error, so it may have missed something in: ${named(tool.unfinished)}.`);
    }
    const others = Object.entries(tool.unmapped);
    if (others.length > 0) lines.push('', `${title}, findings of rules in no compared class: ${others.map(([rule, count]) => `\`${rule}\` ${count}`).join(', ')}.`);
  }
  return lines;
}

export function renderMarkdown(report: ComparisonReport, inputs: CompareInputs): string {
  const { repo, license, commit } = inputs.semgrepRules;
  const notes = setNotes(inputs);
  const lines = [
    '# Our security rules next to other tools',
    '',
    '**No side is the truth here.** Labels can be wrong, our own corpus was written by us, and each tool was built for a different job. A disagreement is a case to look at, not a point for anyone.',
    '',
    `**Semgrep is not shown at its best.** Its current rules are licensed for internal business use only, so it runs with [${repo}](https://github.com/${repo}/tree/${commit}), an archived copy of an earlier public set (${license}). A Semgrep user today has newer rules, and Semgrep's paid engine follows values across files.`,
    '',
    'A finding belongs to a class by the CWE its rule declares. A `-` means that the tool has no rule for the class, or did not read the code: it is not a zero. A tool can also have a rule for a class that looks for one shape of it only: the one XSS rule of eslint-plugin-security looks for disabled template escaping, the cookie rules of Semgrep read the options of express-session, and the cookie queries of CodeQL look at cookies whose name they take for sensitive. Only our plugin is scored twice, with the preset it recommends and with every rule on; the disagreements use the second.',
    '',
    '## Tools',
    '',
    ...renderTools(report),
    ...SETS.flatMap((set) => renderSet(set, report, notes[set.id])),
    ...renderDisagreements(report),
    ...renderLeftOut(report),
  ];
  return `${lines.join('\n')}\n`;
}
