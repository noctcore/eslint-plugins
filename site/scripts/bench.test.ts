import { describe, expect, test } from 'bun:test';

import { readBenchBaseline, readPrecision, renderBenchPage, type BenchBaseline, type Precision } from './bench';

const score = { tp: 1, fn: 1, fp: 1, tn: 1, detection: 0.5, falseAlarm: 0.5, j: 0 };

const SAMPLE: BenchBaseline = {
  plugins: { security: { package: '@noctcore/eslint-plugin-security', rules: ['measured-rule', 'unmeasured-rule'] } },
  rules: { 'security/measured-rule': { ...score, enabledBy: 'recommended', extra: 2, crossFp: 1, crossSafe: 9 } },
  categories: { 'security/demo': { ...score, title: 'Demo', cwe: 'CWE-78', pairs: 2, rules: ['security/measured-rule'], extra: 2 } },
  cases: {
    a: { outcome: 'TP', rule: 'security/measured-rule', file: 'security/demo/a.vuln.js', framework: 'express', title: 'caught | piped <b>' },
    b: { outcome: 'FN', rule: 'security/measured-rule', file: 'security/demo/b.vuln.ts.case', framework: 'koa', title: 'missed' },
    c: { outcome: 'FP', rule: 'security/measured-rule', file: 'security/demo/b.safe.ts', framework: 'koa', title: 'false alarm' },
    d: { outcome: 'TN', rule: 'security/measured-rule', file: 'security/demo/a.safe.js', framework: 'express', title: 'quiet' },
  },
};

const counts = (findings: number, right: number, wrong: number, debatable = 0) => ({
  findings,
  perThousandLines: findings / 10,
  true: right,
  falseAlarm: wrong,
  debatable,
  decided: right + wrong,
  precision: right + wrong === 0 ? null : right / (right + wrong),
});

const agreed = { judged: ['true', 'true'] } as const;
const settled = { judged: ['true', 'false-alarm', 'true'] } as const;

const PRECISION: Precision = {
  baseline: {
    totals: { projects: 1, files: 3, lines: 10_000, findings: 59, parseFailures: 1 },
    notMeasured: ['dates'],
    projects: { 'owner/app': { commit: 'a'.repeat(40), files: 3, lines: 10_000, rules: { 'security/noisy': { findings: 59 } } } },
    rules: {
      'security/silent': counts(0, 0, 0),
      'security/thin-zero': counts(2, 0, 2),
      'security/noisy': counts(40, 6, 4, 2),
      'security/good': counts(12, 9, 1),
      'security/thin-noisy': counts(5, 1, 3),
    },
  },
  triage: [agreed, agreed, agreed, settled],
};

/** The table row of a rule, as its cells after the rule's link. */
function row(page: string, rule: string): string[] {
  const section = page.slice(page.indexOf('## False alarms on real projects'));
  const line = section.split('\n').find((l) => l.startsWith(`| [<code>noctcore-security/<wbr />${rule}</code>]`)) ?? '';
  return line.split(' | ').slice(1).map((cell) => cell.replace(/ ?\|$/, ''));
}

describe('false alarms on real projects', () => {
  const page = renderBenchPage(SAMPLE, PRECISION);

  test('lists the rules with findings first, most findings first', () => {
    const section = page.slice(page.indexOf('### Every rule in a'));
    const order = [...section.matchAll(/^\| \[<code>noctcore-security\/<wbr \/>([a-z-]+)<\/code>\]/gm)].map((m) => m[1]);
    expect(order).toEqual(['noisy', 'good', 'thin-noisy', 'thin-zero', 'silent']);
  });

  test('lets a long rule id break after the plugin, not inside a word', () => {
    expect(page).toContain('| [<code>noctcore-security/<wbr />noisy</code>](/eslint-plugins/rules/security/noisy/) |');
  });

  test('describes the corpus as vulnerable cases with safe twins', () => {
    const prose = page.slice(page.indexOf('## False alarms on real projects')).replace(/\s+/g, ' ');
    expect(prose).toContain('The corpus above pairs each vulnerable case with a safe twin');
    expect(prose).not.toContain('mostly vulnerable');
  });

  test('puts the decided count beside every precision, debatable apart', () => {
    // precision, decided, debatable, judged, findings, per 1,000 lines, issue
    expect(row(page, 'noisy')).toEqual(['**60%**', '10', '2', '12', '40', '4.000', 'yes']);
    expect(row(page, 'good')).toEqual(['**90%**', '10', '0', '10', '12', '1.200', 'no']);
    expect(row(page, 'silent')).toEqual(['-', '0', '0', '0', '0', '0.000', '-']);
  });

  test('marks thin evidence and keeps the zero rows', () => {
    expect(row(page, 'thin-noisy')).toEqual(['**25%** (thin)', '4', '0', '4', '5', '0.500', 'yes']);
    expect(row(page, 'thin-zero')).toEqual(['**0%** (thin)', '2', '0', '2', '2', '0.200', 'no']);
  });

  test('says who judged, how often two agreed and what a true finding means', () => {
    const prose = page.replace(/\s+/g, ' ');
    expect(prose).toContain('no person reviewed');
    expect(prose).toContain('gave the same answer on 3 of 4 (75%)');
    expect(prose).toContain('never that the project is vulnerable');
    expect(prose).toContain('at most 30');
    expect(prose).toContain('at most 5 from one project');
    expect(prose).toContain('describes the judged findings');
    expect(prose).toContain('3 of the 4 rules with findings are under 80% precision');
    expect(prose).toContain('2 of those 3 rules meet the bar');
  });

  test('says how a sample is drawn, not that the table still matches one', () => {
    // A rule that changed since it was judged: 3 of 20 findings have a verdict.
    const rules = { ...PRECISION.baseline.rules, 'security/thin-noisy': { ...counts(5, 0, 3), findings: 20 } };
    const moved = renderBenchPage(SAMPLE, { ...PRECISION, baseline: { ...PRECISION.baseline, rules } }).replace(/\s+/g, ' ');
    expect(moved).not.toContain('was judged in full');
    expect(moved).not.toContain('had at most');
    expect(moved).toContain('A round of judging takes a rule with up to 30 findings in full');
    expect(moved).toContain('a finding reported since has none until the next round');
  });

  test('links each project at its commit and names what is not measured', () => {
    expect(page).toContain(`[\`${'a'.repeat(8)}\`](https://github.com/owner/app/tree/${'a'.repeat(40)})`);
    expect(page).toContain('dates');
    expect(page).toContain('outside this measurement');
  });
});

describe('the benchmark page', () => {
  const page = renderBenchPage(SAMPLE, PRECISION);

  test('has a row per exported rule, measured or not', () => {
    expect(page).toContain('| [`noctcore-security/measured-rule`](/eslint-plugins/rules/security/measured-rule/) | recommended | 1 | 1 | 1 | 1 | 2 | 50% | 50% | **0%** | 1 of 9 |');
    expect(page).toContain('| [`noctcore-security/unmeasured-rule`](/eslint-plugins/rules/security/unmeasured-rule/) | | | | | | | no cases yet | | | |');
  });

  test('lists what each rule catches, misses and wrongly reports, never the quiet safe cases', () => {
    expect(page).toContain('**Catches** (1)');
    expect(page).toContain('**Misses** (1)');
    expect(page).toContain('**Wrongly reports (safe code)** (1)');
    expect(page).toContain('[b.vuln.ts](https://github.com/noctcore/eslint-plugins/blob/main/bench/corpus/security/demo/b.vuln.ts.case)');
    expect(page).not.toContain('quiet');
  });

  test('escapes titles so they cannot break the Markdown', () => {
    expect(page).toContain('caught \\| piped \\<b\\>');
  });

  test('renders the committed baseline', () => {
    const real = renderBenchPage(readBenchBaseline(), readPrecision());
    expect(real).toContain('## security');
    expect(real).toContain('## False alarms on real projects');
    expect(real).toContain('noctcore-security/no-shell-interpolation');
  });
});
