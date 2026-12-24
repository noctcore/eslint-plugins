/**
 * The "Benchmark" page, rendered by scripts/sync.ts from `bench/baseline.json`,
 * `bench/precision/baseline.json` and `bench/precision/triage.json`.
 *
 * The first is what `bun run bench --update` wrote and what CI's ratchet holds
 * the tree to, so the page always shows the numbers of the commit it was built
 * from. The other two are the precision run on real projects and the verdicts
 * on what it found. Nothing here is hand-maintained: one table per measured
 * plugin, one per category, then for each measured rule the cases it catches,
 * misses and wrongly reports, each linked to its file in the corpus, and last
 * the false alarms on real projects.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PER_PROJECT, SAMPLE_SIZE } from '../../bench/src/precision/sample';
import { ENOUGH_DECIDED, FEW_FALSE_ALARMS, needsIssue, PRECISION_FLOOR, readTriage, type TriageEntry, type VerdictCounts } from '../../bench/src/precision/triage';
import { REPO_ROOT, REPO_URL, SITE_BASE } from './inventory';

export const BASELINE_PATH = join(REPO_ROOT, 'bench', 'baseline.json');
const PRECISION_DIR = join(REPO_ROOT, 'bench', 'precision');

type Outcome = 'TP' | 'FN' | 'FP' | 'TN';

interface Score {
  readonly tp: number;
  readonly fn: number;
  readonly fp: number;
  readonly tn: number;
  readonly detection: number | null;
  readonly falseAlarm: number | null;
  readonly j: number | null;
}

/** The parts of bench/src/baseline.ts's `Baseline` this page reads. */
export interface BenchBaseline {
  readonly plugins: Readonly<Record<string, { readonly package: string; readonly rules: readonly string[] }>>;
  readonly rules: Readonly<
    Record<
      string,
      Score & { readonly enabledBy: 'recommended' | 'override'; readonly extra: number; readonly crossFp: number; readonly crossSafe: number }
    >
  >;
  readonly categories: Readonly<
    Record<
      string,
      Score & { readonly title: string; readonly cwe: string | null; readonly pairs: number; readonly rules: readonly string[]; readonly extra: number }
    >
  >;
  readonly cases: Readonly<
    Record<string, { readonly outcome: Outcome; readonly rule: string; readonly file: string; readonly framework: string; readonly title: string }>
  >;
}

export function readBenchBaseline(path = BASELINE_PATH): BenchBaseline {
  return JSON.parse(readFileSync(path, 'utf8')) as BenchBaseline;
}

/** The parts of bench/src/precision/baseline.ts's `PrecisionBaseline` this page reads. */
export interface Precision {
  readonly baseline: {
    readonly totals: Readonly<Record<'projects' | 'files' | 'lines' | 'findings' | 'parseFailures', number>>;
    readonly notMeasured: readonly string[];
    readonly projects: Readonly<
      Record<
        string,
        { readonly commit: string; readonly files: number; readonly lines: number; readonly rules: Readonly<Record<string, { readonly findings: number }>> }
      >
    >;
    readonly rules: Readonly<Record<string, VerdictCounts & { readonly findings: number; readonly perThousandLines: number }>>;
  };
  /** Every verdict, for how often the first two judges agreed. */
  readonly triage: readonly Pick<TriageEntry, 'judged'>[];
}

export function readPrecision(dir = PRECISION_DIR): Precision {
  return {
    baseline: JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8')) as Precision['baseline'],
    triage: readTriage(join(dir, 'triage.json')),
  };
}

function percent(value: number | null): string {
  return value === null ? '-' : `${Math.round(value * 100)}%`;
}

function signed(value: number | null): string {
  if (value === null) return '-';
  const rounded = Math.round(value * 100);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

/** Plain text that is safe inside a Markdown table cell or list item. */
function text(value: string): string {
  return value.replace(/[\\`*_[\]<>|]/g, (c) => `\\${c}`);
}

function ruleLink(rule: string): string {
  const [short, name] = rule.split('/') as [string, string];
  return `[\`noctcore-${short}/${name}\`](${SITE_BASE}/rules/${short}/${name}/)`;
}

/**
 * A rule link whose id may break after the slash, for the narrow first column of the precision table:
 * a browser does not break at a slash by itself, and splits a long id inside a word instead.
 */
function wrappingRuleLink(rule: string): string {
  const [short, name] = rule.split('/') as [string, string];
  return `[<code>noctcore-${short}/<wbr />${name}</code>](${SITE_BASE}/rules/${short}/${name}/)`;
}

function scoreCells(score: Score & { readonly extra: number }): string {
  return `${score.tp} | ${score.fn} | ${score.fp} | ${score.tn} | ${score.extra} | ${percent(score.detection)} | ${percent(score.falseAlarm)} | **${signed(score.j)}**`;
}

const OUTCOME_SECTIONS: readonly { outcome: Outcome; heading: string }[] = [
  { outcome: 'TP', heading: 'Catches' },
  { outcome: 'FN', heading: 'Misses' },
  { outcome: 'FP', heading: 'Wrongly reports (safe code)' },
];

const count = (value: number): string => value.toLocaleString('en-US');

/** Precision as the table shows it: from the counts, and marked when few findings stand behind it. */
function precisionCell(rule: VerdictCounts): string {
  if (rule.decided === 0) return '-';
  return `**${percent(rule.true / rule.decided)}**${rule.decided < ENOUGH_DECIDED ? ' (thin)' : ''}`;
}

/** The "False alarms on real projects" section. */
function renderPrecision({ baseline, triage }: Precision): string[] {
  const { totals } = baseline;
  const floor = percent(PRECISION_FLOOR);
  const rules = Object.entries(baseline.rules).sort(([a, x], [b, y]) => y.findings - x.findings || (a < b ? -1 : 1));
  const reported = rules.filter(([, r]) => r.findings > 0);
  const under = reported.filter(([, r]) => r.decided > 0 && r.true / r.decided < PRECISION_FLOOR);
  const zero = under.filter(([, r]) => r.true === 0);
  const agreed = triage.filter((entry) => entry.judged[0] === entry.judged[1]).length;
  const judged = rules.reduce((total, [, r]) => total + r.true + r.falseAlarm + r.debatable, 0);
  return [
    '## False alarms on real projects',
    '',
    'The corpus above pairs each vulnerable case with a safe twin written to look like it, so it says little about',
    'ordinary code. Real projects are mostly safe code, so a second run lints',
    `${totals.projects} open-source projects at pinned commits (${count(totals.files)} files, ${count(totals.lines)} lines, ${count(totals.findings)} findings)`,
    'with every plugin\'s `recommended` preset, and a sample of what it reports is judged.',
    '',
    `**${under.length} of the ${reported.length} rules with findings are under ${floor} precision** on their judged sample, ${zero.length} of them at 0%.`,
    `${reported.filter(([, r]) => needsIssue(r)).length} of those ${under.length} rules meet the bar that asks for an issue: under ${floor} with at least ${ENOUGH_DECIDED} decided findings, or,`,
    `with fewer decided, under ${floor} with at least ${FEW_FALSE_ALARMS} false alarms.`,
    '',
    '### How the findings were judged',
    '',
    '- **Agents judged them, and no person reviewed the verdicts.** Two judged each sampled finding without seeing',
    `  each other's answer, from the code around it and the rule's docs page. They gave the same answer on ${agreed} of ${triage.length} (${percent(triage.length === 0 ? null : agreed / triage.length)});`,
    '  a third judged the rest.',
    '- **True** means the pattern the rule\'s docs describe is present on that line, never that the project is',
    '  vulnerable. **False alarm** means it is not, limits the docs admit to included. **Debatable** means the pattern',
    '  is there but whether it matters depends on the project\'s policy, or the judges did not settle it.',
    // How a sample is drawn (`sampleRule`), not what the table holds: verdicts stay as the rules and their findings move.
    `- **Only a sample was judged.** A round of judging takes a rule with up to ${SAMPLE_SIZE} findings in full. From a rule with more it`,
    `  takes at most ${SAMPLE_SIZE}, at most ${PER_PROJECT} from one project, production code first, in an order nobody chose. A verdict stays while its`,
    '  finding is reported, and a finding reported since has none until the next round, so **Judged** can differ from these',
    '  numbers. A precision describes the judged findings, not every finding of the rule.',
    '- **Expect less on your own code.** Rules are fixed while reading what they report on these projects, so the numbers',
    '  flatter them. In a test on projects nobody had read, 23 changed rules got 44% of their judged findings right,',
    '  against 72% on the projects they were fixed on.',
    '',
    `### Every rule in a \`recommended\` preset`,
    '',
    '**Precision** is true findings over true findings and false alarms; **Decided** is how many that is, and',
    `debatable ones are counted apart. **(thin)** marks fewer than ${ENOUGH_DECIDED} decided findings: one more verdict could move such a`,
    `number a long way. **Judged** counts the sampled findings the rule still reports, ${count(judged)} in all.`,
    'The last column says whether a rule is over the bar that asks for an issue, and **Per 1k lines** is findings per',
    '1,000 lines of all the code linted.',
    '',
    // Precision and what stands behind it come first: they are what a narrow screen shows before any scrolling.
    '<div class="precision-table">',
    '',
    '| Rule | Precision | Decided | Debatable | Judged | Findings | Per 1k lines | Over the bar |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...rules.map(([id, r]) => {
      const issue = r.decided === 0 ? '-' : needsIssue(r) ? 'yes' : 'no';
      return `| ${wrappingRuleLink(id)} | ${precisionCell(r)} | ${r.decided} | ${r.debatable} | ${r.true + r.falseAlarm + r.debatable} | ${count(r.findings)} | ${r.perThousandLines.toFixed(3)} | ${issue} |`;
    }),
    '',
    '</div>',
    '',
    '### Projects',
    '',
    `The list is [\`bench/precision/manifest.json\`](${REPO_URL}/blob/main/bench/precision/manifest.json). No code of theirs is stored here.`,
    `${totals.parseFailures} files do not parse and are not measured.`,
    '',
    '| Project | Commit | Files | Lines | Findings |',
    '| --- | --- | ---: | ---: | ---: |',
    ...Object.entries(baseline.projects).map(([repo, p]) => {
      const findings = Object.values(p.rules).reduce((total, r) => total + r.findings, 0);
      return `| [${text(repo)}](https://github.com/${repo}) | [\`${p.commit.slice(0, 8)}\`](https://github.com/${repo}/tree/${p.commit}) | ${count(p.files)} | ${count(p.lines)} | ${count(findings)} |`;
    }),
    '',
    '### Not measured',
    '',
    `- The ${baseline.notMeasured.join(', ')} plugins: their \`recommended\` preset turns no rule on.`,
    '- Every rule that is not in a `recommended` preset is outside this measurement, so nothing here says how often it',
    '  is wrong.',
    '- What the rules miss on these projects: only reported lines were judged.',
    '',
  ];
}

export function renderBenchPage(baseline: BenchBaseline, precision: Precision): string {
  const out: string[] = [
    '---',
    '# Generated by site/scripts/sync.ts from bench/baseline.json (`bun run bench --update`) and bench/precision/',
    '# (`bun run bench:precision --update`).',
    'title: Benchmark',
    'description: What each rule catches and wrongly reports on a labeled corpus, and how often it is wrong on real projects.',
    'sidebar:',
    '  order: 3',
    '---',
    '',
    'Rule tests only cover the cases each rule\'s author thought of. The bench measures the rules against a separate',
    `[labeled corpus](${REPO_URL}/tree/main/bench/corpus): every vulnerable case has a safe twin of the same shape that`,
    'differs only by its guard (an allowlist, a containment check, escaping, schema validation), so a rule that over-fires',
    'shows up as clearly as one that misses. The cases are written in Express, Koa, NestJS and plain Node shapes, in',
    'JavaScript and TypeScript.',
    '',
    'Each plugin runs with its `recommended` preset. A rule the preset leaves off is switched on for its own category',
    '("override" below), with default options unless the category says otherwise.',
    '',
    '- **Detection**: the share of vulnerable cases the rule reports on the labelled line (TP / (TP + FN)).',
    '- **False alarms**: the share of safe twins the rule reports anything in (FP / (FP + TN)).',
    '- **J** (Youden\'s J): detection minus false alarms. 100% is perfect, 0% is no better than chance.',
    '- **Extra**: reports on an unlabelled line of a vulnerable case. Not in the four counts, and often a real false',
    '  alarm on the code around the sink.',
    '- **Elsewhere**: safe cases of other categories the rule reported, out of those it ran on (a preset rule runs on',
    '  all of them). They are recorded as false alarms, but kept out of the rates, which compare paired twins.',
    '',
    'These rules are single-file and syntactic: they see one call at a time and no data flow across functions or files.',
    'Read a miss below as a statement of that scope, not a promise it will be fixed. CI fails when any recorded case',
    `gets worse than the [committed baseline](${REPO_URL}/blob/main/bench/baseline.json): no rule loses a catch or gains`,
    'a false alarm, and no handled case is deleted, without an explicit flag that shows up in review. New cases can',
    'still lower a rate, because a case a rule misses may be added before the rule learns it.',
    '',
    'The corpus says little about noise. For that, see [False alarms on real projects](#false-alarms-on-real-projects)',
    'at the end of this page.',
    '',
  ];

  for (const [short, plugin] of Object.entries(baseline.plugins)) {
    out.push(`## ${short}`, '', `\`${plugin.package}\`, every rule it exports:`, '');
    out.push('| Rule | Enabled by | TP | FN | FP | TN | Extra | Detection | False alarms | J | Elsewhere |');
    out.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const name of plugin.rules) {
      const id = `${short}/${name}`;
      const score = baseline.rules[id];
      out.push(
        score === undefined
          ? `| ${ruleLink(id)} | | | | | | | no cases yet | | | |`
          : `| ${ruleLink(id)} | ${score.enabledBy} | ${scoreCells(score)} | ${score.crossFp} of ${score.crossSafe} |`,
      );
    }
    out.push('', '| Category | CWE | Pairs | TP | FN | FP | TN | Extra | Detection | False alarms | J |');
    out.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const [id, category] of Object.entries(baseline.categories)) {
      if (!id.startsWith(`${short}/`)) continue;
      out.push(`| ${text(category.title)} | ${category.cwe ?? '-'} | ${category.pairs} | ${scoreCells(category)} |`);
    }
    out.push('');

    for (const name of plugin.rules) {
      const id = `${short}/${name}`;
      if (baseline.rules[id] === undefined) continue;
      out.push(`### \`${id}\``, '');
      const cases = Object.values(baseline.cases).filter((c) => c.rule === id);
      // Own-category cases and safe cases elsewhere alike: a false alarm anywhere is listed.
      for (const { outcome, heading } of OUTCOME_SECTIONS) {
        const matching = cases.filter((c) => c.outcome === outcome);
        out.push(`**${heading}** (${matching.length})`, '');
        if (matching.length === 0) out.push('- none', '');
        else {
          for (const c of matching) {
            const name = (c.file.split('/').pop() ?? c.file).replace(/\.case$/, '');
            out.push(`- ${text(c.title)} (${c.framework}, [${text(name)}](${REPO_URL}/blob/main/bench/corpus/${c.file}))`);
          }
          out.push('');
        }
      }
    }
  }
  out.push(...renderPrecision(precision));
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
