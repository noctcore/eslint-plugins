import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { offlineContainerArgs } from '../src/container';
import { buildRecord, locations, serialize, type Location, type PrecisionBaseline, type PrecisionRecord, type RecordedFindings } from '../src/precision/baseline';
import { changedRules, changedVerdicts } from '../src/precision/changes';
import { findingKeys, lintProject, type Finding, type ProjectResult } from '../src/precision/lint';
import { readPrecisionManifest, type PrecisionProject } from '../src/precision/manifest';
import { comparePrecision, judgePrecision, type PrecisionComparison } from '../src/precision/ratchet';
import { renderPrecisionMarkdown } from '../src/precision/report';
import { loadPrecisionRules, pluginNames, precisionRules } from '../src/precision/rules';
import { excerpt, PER_PROJECT, projectAsRecorded, SAMPLE_SIZE, sampleRule } from '../src/precision/sample';
import { countVerdicts, needsIssue, parseTriage, readTriage, settle, TriageError, type TriageEntry, type Verdict, type VerdictCounts } from '../src/precision/triage';
import { cached, DEMO, entry, location, pluginOf, projectNamed, reportIdentifiers, scratch } from './precision-helpers';
import { SHA } from './tar-fixture';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

describe('linting a project', () => {
  it('records a throw in create and in a visitor, and keeps the other rules on the file', async () => {
    const root = await cached({ 'src/bad.ts': 'boom;\nother;\n', 'src/good.ts': 'fine;\n' });
    let calls = 0;
    const rules = precisionRules([
      pluginOf({
        'all-names': reportIdentifiers,
        'in-create': (context) => {
          if (context.filename.endsWith('bad.ts')) throw new Error('no create\nsecond line');
          return reportIdentifiers(context);
        },
        'in-visitor': (context) => ({
          Identifier(node) {
            calls++;
            context.report({ node, message: 'before the throw' });
            if ('name' in node && node.name === 'boom') throw new TypeError('no visitor');
          },
        }),
      }),
    ]);
    const result = lintProject(DEMO, root, scratch(), rules) as ProjectResult;
    expect(result.crashes).toEqual([
      { rule: 'demo/in-create', path: 'src/bad.ts', message: 'no create' },
      { rule: 'demo/in-visitor', path: 'src/bad.ts', message: 'no visitor' },
    ]);
    // Off for the rest of the file that broke it, on again for the next.
    expect(calls).toBe(2);
    expect(result.findings.map((f) => `${f.rule} ${f.path}:${f.line}`)).toEqual([
      'demo/all-names src/bad.ts:1',
      'demo/all-names src/bad.ts:2',
      'demo/all-names src/good.ts:1',
      'demo/in-create src/good.ts:1',
      'demo/in-visitor src/good.ts:1',
    ]);
    expect([...rules.monitor.milliseconds.keys()].sort()).toEqual(['demo/all-names', 'demo/in-create', 'demo/in-visitor']);
  });

  it('ignores inline config without taking its notice for a parse failure, and lists a real one', async () => {
    const root = await cached({
      'src/a.ts': '/* eslint-disable */\nname;\n// eslint-disable-next-line demo/all-names\nother;',
      'src/broken.ts': 'const = ;\nconst b = 1;\n',
      'src/app/(main)/[id]/page.tsx': 'export default () => <p />;\n',
    });
    const result = lintProject(DEMO, root, scratch(), precisionRules([pluginOf({ 'all-names': reportIdentifiers })])) as ProjectResult;
    expect(result.parseFailures).toEqual([{ path: 'src/broken.ts', message: expect.stringMatching(/^1: Parsing error/u) as string }]);
    expect(result.findings.filter((f) => f.path === 'src/a.ts').map((f) => f.line)).toEqual([2, 4]);
    // The file that does not parse is counted as a file and adds no lines.
    expect(result).toMatchObject({ files: 3, lines: 5, productionLines: 5 });
  });

  it('gives rules the files around the linted one, and leaves nothing behind', async () => {
    const root = await cached({ 'src/a.ts': 'x;', 'src/b.ts': 'y;', 'package.json': '{}' });
    const seen: string[] = [];
    const work = scratch();
    lintProject(DEMO, root, work, precisionRules([pluginOf({ look: (context) => {
      seen.push(...readdirSync(dirname(context.filename)), ...readdirSync(context.cwd));
      return {};
    } })]));
    expect(new Set(seen)).toEqual(new Set(['a.ts', 'b.ts', 'src', 'package.json', '.git']));
    expect(readdirSync(work)).toEqual([]);
  });

  it('lints a source whose extension is in capitals', async () => {
    const root = await cached({ 'src/run.JS': 'one;\n', 'src/Run.Ts': 'two;\n', 'src/App.TSX': '(<p />);\nthree;\n' });
    const result = lintProject(DEMO, root, scratch(), precisionRules([pluginOf({ 'all-names': reportIdentifiers })])) as ProjectResult;
    expect(result).toMatchObject({ files: 3, lines: 4, parseFailures: [] });
    expect(result.findings.map((f) => `${f.path}:${f.line}`)).toEqual(['src/App.TSX:2', 'src/Run.Ts:1', 'src/run.JS:1']);
  });

  it('stops when no config applies to a file, instead of counting it as linted', async () => {
    const root = await cached({ 'src/a.ts': 'x;\n' });
    const rules = precisionRules([pluginOf({ 'all-names': reportIdentifiers })]);
    const config = rules.config.map((c) => ({ ...c, files: ['**/*.js'] }));
    expect(() => lintProject(DEMO, root, scratch(), { ...rules, config })).toThrow(/owner\/demo\/src\/a\.ts was not linted: No matching configuration/u);
  });

  it('has no result for a project that was not fetched', () => {
    expect(lintProject(DEMO, scratch(), scratch(), precisionRules([]))).toBeNull();
  });

  it('measures every recommended rule of every plugin, and names the plugins that enable none', async () => {
    const rules = await loadPrecisionRules(REPO_ROOT);
    const short = pluginNames(REPO_ROOT);
    expect(rules.notMeasured).toEqual(['architecture', 'dates', 'monorepo']);
    expect(new Set([...rules.rules.map((r) => r.split('/')[0]), ...rules.notMeasured])).toEqual(new Set(short));
    const root = await cached({ 'src/run.js': "exports.run = (key, body, given) => createHmac('sha256', key).update(body).digest('hex') === given;\n" });
    const result = lintProject(DEMO, root, scratch(), rules) as ProjectResult;
    expect(result.crashes).toEqual([]);
    expect(result.findings.map((f) => f.rule)).toContain('security/no-timing-unsafe-compare');
  });
});

describe('finding keys', () => {
  /** Keys of reports by rule demo/x, each at a line and the text it starts at there. */
  const keys = (lines: string[], ...at: [line: number, text?: string][]): string[] =>
    findingKeys('owner/demo', 'src/a.ts', lines, at.map(([line, text]) => ({ rule: 'demo/x', line, column: (lines[line - 1] ?? '').indexOf(text ?? (lines[line - 1] ?? '').trim()) + 1 })));

  it('tells equal lines apart, and two reports on one line', () => {
    expect(new Set(keys(['log(a);', '  log(a);'], [1], [2])).size).toBe(2);
    expect(new Set(keys(['log(a);'], [1], [1])).size).toBe(2);
    expect(new Set(keys(['log(a);'], [1], [1, 'a'])).size).toBe(2);
  });

  it('survives a line moving or being indented, and not a change to its text', () => {
    expect(keys(['', '', '    log(a);'], [3])).toEqual(keys(['log(a);'], [1]));
    expect(keys(['log(b);'], [1])).not.toEqual(keys(['log(a);'], [1]));
  });

  it('does not depend on what else the rule reports', () => {
    const lines = ['log(err);', 'x;', '  log(err);', 'env.A || env.B;'];
    const [, second, , right] = keys(lines, [1], [3], [4, 'env.A'], [4, 'env.B']);
    expect(keys(lines, [3])).toEqual([second]);
    expect(keys(lines, [4, 'env.B'])).toEqual([right]);
    // Nor on the order of the reports.
    expect(keys(lines, [3], [1])[0]).toBe(second);
  });

  it('ends when the file gains or loses an equal line, which would shift the count', () => {
    const [first, second] = keys(['log(err);', 'log(err);'], [1], [2]);
    const three = keys(['log(err);', 'log(err);', 'log(err);'], [1], [2], [3]);
    expect(three).not.toContain(first);
    expect(three).not.toContain(second);
  });

  it('depends on the project, the rule and the path', () => {
    const one = (repo: string, path: string, rule: string): string => findingKeys(repo, path, ['x'], [{ rule, line: 1, column: 1 }])[0] ?? '';
    expect(new Set([one('a/b', 'c', 'd/e'), one('a/x', 'c', 'd/e'), one('a/b', 'x', 'd/e'), one('a/b', 'c', 'd/x')]).size).toBe(4);
  });
});

describe('sampling', () => {
  it('judges a rule with few findings in full, production code first', () => {
    const findings = Array.from({ length: SAMPLE_SIZE }, (_, i) => location(i, 'owner/demo', i % 2 === 0 ? 'test/a.ts' : 'src/a.ts'));
    const sample = sampleRule(findings);
    expect(sample).toHaveLength(SAMPLE_SIZE);
    expect(sample.map((l) => l.path)).toEqual([...Array<string>(15).fill('src/a.ts'), ...Array<string>(15).fill('test/a.ts')]);
  });

  it('holds the caps and does not depend on the order it is given', () => {
    const findings = Array.from({ length: 400 }, (_, i) => location(i, `owner/p${i % 10}`, i % 3 === 0 ? 'src/a.ts' : 'test/a.ts'));
    const sample = sampleRule(findings);
    expect(sample).toHaveLength(SAMPLE_SIZE);
    expect(sampleRule([...findings].reverse())).toEqual(sample);
    for (const project of new Set(sample.map((l) => l.project))) expect(sample.filter((l) => l.project === project).length).toBeLessThanOrEqual(PER_PROJECT);
    expect(sample.every((l) => l.path === 'src/a.ts')).toBe(true);
    // One project cannot fill the sample, even when it has every finding.
    expect(sampleRule(findings.map((l) => ({ ...l, project: 'owner/one' })))).toHaveLength(PER_PROJECT);
  });

  it('takes the code of a finding only from the commit the record is of', () => {
    const baseline = buildRecord({
      projects: [DEMO], rules: ['demo/x'], notMeasured: [], triage: [], committed: null,
      results: [{ repo: DEMO.repo, commit: SHA, files: 1, lines: 1, productionLines: 1, skipped: {}, parseFailures: [], crashes: [], findings: [] }],
    }).baseline;
    expect(projectAsRecorded(DEMO.repo, [DEMO], baseline)).toBe(DEMO);
    expect(projectAsRecorded(DEMO.repo, [projectNamed(DEMO.repo, 'b'.repeat(40))], baseline)).toBeNull();
    expect(projectAsRecorded(DEMO.repo, [], baseline)).toBeNull();
    expect(projectAsRecorded('owner/unknown', [projectNamed('owner/unknown')], baseline)).toBeNull();
  });

  it('marks the reported line and strips control characters', () => {
    expect(excerpt('one\ntwo\u001b[2J\nthree\u202e\tx\nfour', 2, 1)).toBe('  1 | one\n> 2 | two?[2J\n  3 | three?\tx');
  });
});

describe('triage', () => {
  const problems = (...entries: unknown[]): readonly string[] => {
    try {
      parseTriage({ entries });
      return [];
    } catch (error) {
      return (error as TriageError).problems;
    }
  };

  it('takes what two judges agree on, else the third, else debatable', () => {
    expect(settle(['true', 'true'])).toBe('true');
    expect(settle(['true', 'false-alarm'])).toBe('debatable');
    expect(settle(['true', 'false-alarm', 'false-alarm'])).toBe('false-alarm');
  });

  it('names every problem of an entry', () => {
    const good = entry(location(1), ['true', 'true']);
    expect(problems(good)).toEqual([]);
    expect(problems(good, good)).toEqual([expect.stringContaining('judged twice')]);
    expect(problems({ ...good, verdict: 'false-alarm' })).toEqual([expect.stringContaining('"verdict" must be true')]);
    expect(problems({ ...good, judged: ['true'] })).toEqual([expect.stringContaining('"judged" must hold')]);
    expect(problems({ ...good, judged: ['true', 'toString'] })).toEqual([expect.stringContaining('"judged" must hold')]);
    expect(problems({ ...good, reviewer: 'owner', reason: '', key: 'x', line: 0, commit: 'main' })).toHaveLength(5);
  });

  it('reads the committed file', () => {
    expect(() => readTriage(join(REPO_ROOT, 'bench', 'precision', 'triage.json'))).not.toThrow();
  });

  it.each([
    [8, 2, false],
    [7, 3, true],
    [9, 0, false],
    [6, 3, true],
    [5, 2, false],
    [0, 2, false],
    [0, 3, true],
    // 79.99% rounds to 80% and is still below it.
    [15999, 4001, true],
    [0, 0, false],
  ])('%i true and %i false alarms: issue %s', (yes, no, issue) => {
    const verdicts = (count: number, verdict: Verdict): { verdict: Verdict }[] => Array.from({ length: count }, () => ({ verdict }));
    const counts = countVerdicts([...verdicts(yes, 'true'), ...verdicts(no, 'false-alarm'), ...verdicts(50, 'debatable')]);
    expect(counts.decided).toBe(yes + no);
    expect(needsIssue(counts)).toBe(issue);
  });
});

describe('the ratchet', () => {
  const finding = (l: Location): Finding => ({ key: l.key, rule: l.rule, path: l.path, line: l.line, message: 'm' });
  const result = (repo: string, at: readonly Location[], overrides: Partial<ProjectResult> = {}): ProjectResult => ({
    repo, commit: SHA, files: 3, lines: 1000, productionLines: 500, skipped: {}, parseFailures: [], crashes: [], findings: at.map(finding), ...overrides,
  });
  interface Run {
    readonly projects?: readonly PrecisionProject[];
    readonly results: readonly ProjectResult[];
    readonly unfetched?: readonly string[];
    readonly triage?: readonly TriageEntry[];
    readonly rules?: readonly string[];
  }
  const OTHER = projectNamed('owner/other');
  const record = ({ projects = [DEMO, OTHER], results, triage = [], rules = ['demo/x'] }: Run, committed: PrecisionRecord | null): PrecisionRecord =>
    buildRecord({ projects, results, rules, notMeasured: [], triage, committed });
  const compare = (before: Run | null, now: Run): PrecisionComparison => {
    const committed = before === null ? null : record(before, null);
    return comparePrecision({
      projects: now.projects ?? [DEMO, OTHER],
      results: now.results,
      unfetched: (now.unfetched ?? []).map((repo) => ({ repo, reason: 'HTTP 503' })),
      triage: now.triage ?? [],
      committed,
      current: record(now, committed),
    });
  };
  const CHECK = { check: true, update: false, allowRegressions: false };
  const UPDATE = { check: false, update: true, allowRegressions: false };
  const base = [location(1), location(2)];
  const others = [location(3, 'owner/other')];
  const before: Run = { results: [result('owner/demo', base), result('owner/other', others)] };
  const now = (at: readonly Location[], overrides: Partial<ProjectResult> = {}): Run => ({ results: [result('owner/demo', at, overrides), result('owner/other', others)] });

  const noisy = [...base, ...others].map((l) => entry(l, ['false-alarm', 'false-alarm']));
  /** `demo/new` joins with `findings` findings in one project, `judged` of them judged true. */
  const joining = (judged: number, findings = 17): PrecisionComparison => {
    const found = Array.from({ length: findings }, (_, i) => ({ ...location(20 + i), rule: 'demo/new' }));
    return compare(before, { ...now([...base, ...found]), rules: ['demo/new', 'demo/x'], triage: found.slice(0, judged).map((l) => entry(l, ['true', 'true'])) });
  };

  it('passes an identical run', () => {
    const comparison = compare(before, now(base));
    expect(comparison).toMatchObject({ blockers: [], gained: [], lost: [], upToDate: true });
    expect(judgePrecision(comparison, CHECK).ok).toBe(true);
  });

  it('fails a stale record, and lets --update write it', () => {
    const comparison = compare(before, now([location(1)]));
    expect(comparison.blockers).toEqual([]);
    expect(judgePrecision(comparison, CHECK)).toMatchObject({ ok: false, write: false });
    expect(judgePrecision(comparison, UPDATE)).toMatchObject({ ok: true, write: true });
    expect(judgePrecision(comparison, { ...CHECK, check: false }).ok).toBe(true);
    // The same number of findings in other places is stale too.
    expect(compare(before, now([location(1), location(9)])).upToDate).toBe(false);
  });

  it.each<[string, () => PrecisionComparison, string]>([
    ['a lost true finding', () => compare(before, { ...now([location(1)]), triage: [entry(location(2), ['true', 'true'])] }), 'true finding lost: demo/x at owner/demo/src/a.ts:3'],
    ['a false alarm that came back', () => compare(before, { ...now([...base, location(9)]), triage: [entry(location(9), ['false-alarm', 'false-alarm'])] }), 'false alarm returned'],
    ['a crash', () => compare(before, now(base, { crashes: [{ rule: 'demo/x', path: 'src/b.ts', message: 'boom' }] })), 'crash: demo/x threw on owner/demo/src/b.ts: boom'],
    ['a new parse failure', () => compare(before, now(base, { parseFailures: [{ path: 'src/b.ts', message: '1: no' }] })), 'parse failure: owner/demo/src/b.ts'],
    ['six findings nobody judged', () => compare(before, now([...base, ...[11, 12, 13, 14, 15, 16].map((n) => location(n))])), 'demo/x gained 6 findings'],
    ['six swapped for as many', () => compare({ results: [result('owner/demo', [21, 22, 23, 24, 25, 26].map((n) => location(n))), result('owner/other', others)] }, now([11, 12, 13, 14, 15, 16].map((n) => location(n)))), 'demo/x gained 6 findings'],
    ['fewer files at the same commit', () => compare(before, now(base, { files: 2 })), 'fewer files linted: owner/demo had 3, now 2'],
    ['a dropped project', () => compare(before, { projects: [DEMO], results: [result('owner/demo', base)] }), 'project dropped: owner/other'],
    ['two projects not fetched', () => compare(before, { results: [], unfetched: ['owner/demo', 'owner/other'] }), '2 projects could not be fetched'],
    ['an unfetched project with nothing recorded', () => compare({ projects: [DEMO], results: [result('owner/demo', base)] }, { results: [result('owner/demo', base)], unfetched: ['owner/other'] }), 'has no recorded values'],
    ['a project fetched but not linted', () => compare(before, { results: [result('owner/demo', base)] }), 'owner/other was fetched but has no lint result'],
    ['a project linted at another commit', () => compare(before, now(base, { commit: 'b'.repeat(40) })), 'owner/demo was fetched but has no lint result'],
    ['a verdict that names another place', () => compare(before, { ...now(base), triage: [entry(location(1), ['true', 'true'], { path: 'src/b.ts' })] }), 'but the finding is'],
    ['a verdict that names another line of the same commit', () => compare(before, { ...now(base), triage: [entry(location(1), ['true', 'true'], { line: 999 })] }), 'src/a.ts:999, but the finding is demo/x at owner/demo/src/a.ts:2'],
    ['a rule under the floor, though nothing changed', () => compare({ ...before, triage: noisy }, { ...now(base), triage: noisy }), 'demo/x is in `recommended` with a precision of 0% (0 of 3 decided findings are true)'],
    ['a rule that joins with a finding nobody judged', () => compare(before, { ...now([...base, { ...location(9), rule: 'demo/new' }]), rules: ['demo/new', 'demo/x'] }), 'demo/new joined `recommended` with 0 of its 1 findings judged, and needs 1'],
    ['a rule that joins with too few verdicts', () => joining(9), 'demo/new joined `recommended` with 9 of its 17 findings judged, and needs 10'],
  ])('blocks %s, unless it is recorded on purpose', (_name, comparison, blocker) => {
    const compared = comparison();
    expect(compared.blockers).toEqual([expect.stringContaining(blocker)]);
    expect(judgePrecision(compared, CHECK).ok).toBe(false);
    expect(judgePrecision(compared, UPDATE)).toMatchObject({ ok: false, write: false });
    expect(judgePrecision(compared, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true });
  });

  it('lets a rule join once ten of its findings are judged, and does not count the others as gained', () => {
    expect(joining(10).blockers).toEqual([]);
  });

  it('asks a joining rule for no more verdicts than its sample has', () => {
    const findings = SAMPLE_SIZE + 1;
    expect(joining(PER_PROJECT - 1, findings).blockers).toEqual([expect.stringContaining(`and needs ${PER_PROJECT}`)]);
    expect(joining(PER_PROJECT, findings).blockers).toEqual([]);
  });

  it('vouches for nothing when no project was linted and none failed to fetch', () => {
    const comparison = compare(before, { results: [] });
    expect(comparison.blockers).toEqual([expect.stringContaining('owner/demo was fetched but'), expect.stringContaining('owner/other was fetched but')]);
    expect(judgePrecision(comparison, CHECK).ok).toBe(false);
    expect(judgePrecision(comparison, UPDATE)).toMatchObject({ ok: false, write: false });
  });

  it('does not block five new findings, a false alarm that went away, or a known parse failure', () => {
    expect(compare(before, now([...base, ...[11, 12, 13, 14, 15].map((n) => location(n))])).blockers).toEqual([]);
    expect(compare(before, { ...now([location(1)]), triage: [entry(location(2), ['false-alarm', 'false-alarm'])] }).blockers).toEqual([]);
    const failing = { parseFailures: [{ path: 'src/b.ts', message: '1: no' }] };
    expect(compare(now(base, failing), now(base, failing))).toMatchObject({ blockers: [], upToDate: true });
  });

  it('keeps each verdict on its own line when the rule stops reporting an equal one', () => {
    const lines = ['log(err);', '', 'log(err);'];
    const at = (...reported: number[]): Location[] => {
      const reports = reported.map((line) => ({ rule: 'demo/x', line, column: 1 }));
      return findingKeys('owner/demo', 'src/a.ts', lines, reports).map((key, i) => ({ key, project: 'owner/demo', rule: 'demo/x', path: 'src/a.ts', line: reported[i] ?? 0 }));
    };
    const [alarm, real] = at(1, 3) as [Location, Location];
    const triage = [entry(alarm, ['false-alarm', 'false-alarm']), entry(real, ['true', 'true'])];
    const comparison = compare({ results: [result('owner/demo', [alarm, real])], projects: [DEMO], triage }, { results: [result('owner/demo', at(3))], projects: [DEMO], triage });
    expect(comparison).toMatchObject({ blockers: [], gained: [], lost: [{ line: 1 }], unmatched: [{ line: 1 }] });
    expect(record({ results: [result('owner/demo', at(3))], projects: [DEMO], triage }, null).baseline.rules['demo/x']).toMatchObject({ true: 1, falseAlarm: 0, precision: 1 });
  });

  it('lets a verdict given at an earlier commit follow its code to another line', () => {
    const triage = [entry(location(1), ['true', 'true'], { line: 999, commit: 'b'.repeat(40) })];
    expect(compare(before, { ...now(base), triage })).toMatchObject({ blockers: [], unmatched: [] });
  });

  it('names a verdict that matches no finding, whatever the outcome, without failing for it', () => {
    const triage = [entry(location(1), ['true', 'false-alarm']), entry(location(99), ['true', 'true'])];
    const comparison = compare({ ...before, triage }, { ...now(base), triage });
    expect(comparison).toMatchObject({ blockers: [], upToDate: true, unmatched: [{ line: 100 }] });
    const named = expect.stringContaining('unmatched verdict 000000') as string;
    for (const mode of [CHECK, UPDATE]) {
      expect(judgePrecision(comparison, mode)).toMatchObject({ ok: true });
      expect(judgePrecision(comparison, mode).lines).toContainEqual(named);
      expect(judgePrecision({ ...comparison, blockers: ['x'] }, mode).lines).toContainEqual(named);
    }
    expect(judgePrecision({ ...comparison, upToDate: false }, CHECK).lines).toContainEqual(named);
    const run = now(base);
    const markdown = renderPrecisionMarkdown({ baseline: record({ ...run, triage }, null).baseline, projects: [DEMO, OTHER], results: run.results, milliseconds: {}, triage, comparison });
    expect(markdown).toContain('1 findings were judged by agents, no person reviewed them, and the two judges agreed on 0%');
    expect(markdown).toContain('## Verdicts that match no finding (1)');
  });

  it('counts only gains where the same rule read the same code before', () => {
    const many = [11, 12, 13, 14, 15, 16].map((n) => location(n));
    const moved = { projects: [projectNamed('owner/demo', 'b'.repeat(40)), OTHER], results: [result('owner/demo', many, { commit: 'b'.repeat(40) }), result('owner/other', others)] };
    expect(compare(before, moved).blockers).toEqual([]);
    const joined = many.map((l) => ({ ...l, rule: 'demo/new' }));
    // A false alarm judged before the rule joined has not come back; the floor decides about it.
    const judge = (alarms: number): TriageEntry[] => joined.map((l, i) => (i < alarms ? entry(l, ['false-alarm', 'false-alarm']) : entry(l, ['true', 'true'])));
    const join = (alarms: number): readonly string[] => compare(before, { ...now([...base, ...joined]), rules: ['demo/new', 'demo/x'], triage: judge(alarms) }).blockers;
    expect(join(1)).toEqual([]);
    expect(join(3)).toEqual([expect.stringContaining('demo/new is in `recommended` with a precision of 50%')]);
    // One without a finding has nothing to judge.
    expect(compare(before, { ...now(base), rules: ['demo/new', 'demo/x'] }).blockers).toEqual([]);
    expect(compare(null, now(many)).blockers).toEqual([]);
  });

  it('keeps the recorded values of one project that was not fetched, totals included', () => {
    const run: Run = { results: [result('owner/demo', base)], unfetched: ['owner/other'] };
    const comparison = compare(before, run);
    expect(comparison).toMatchObject({ blockers: [], upToDate: true, carried: ['owner/other'] });
    expect(judgePrecision(comparison, CHECK).lines[0]).toContain('owner/other');
  });

  it('records counts, rates and verdicts per rule, only for findings still reported', () => {
    const support = location(4, 'owner/demo', 'test/a.ts');
    const triage = [entry(base[0] as Location, ['true', 'true']), entry(support, ['false-alarm', 'false-alarm']), entry(location(99), ['false-alarm', 'false-alarm'])];
    const { baseline, findings } = record({ ...now([...base, support]), triage, rules: ['demo/silent', 'demo/x'] }, null);
    expect(baseline.rules['demo/x']).toEqual({
      findings: 4, production: 3, perThousandLines: 2, productionPerThousandLines: 3, projects: 2, crashes: 0, true: 1, falseAlarm: 1, debatable: 0, decided: 2, precision: 0.5,
    });
    expect(baseline.rules['demo/silent']).toMatchObject({ findings: 0, precision: null });
    expect(locations(findings).map((l) => l.key).sort()).toEqual([...base, support, ...others].map((l) => l.key).sort());
  });

  it('lists the verdicts that were removed or changed since the base branch, and no new one', () => {
    const [removed, turned, kept] = [...base, ...others] as [Location, Location, Location];
    const was = [entry(removed, ['false-alarm', 'false-alarm']), entry(turned, ['false-alarm', 'false-alarm']), entry(kept, ['true', 'true'])];
    const triage = [entry(turned, ['true', 'true']), entry(kept, ['true', 'true']), entry(location(9), ['true', 'true'])];
    const run = { ...now(base), triage };
    const { baseline, findings } = record(run, null);
    const markdown = renderPrecisionMarkdown({
      baseline, projects: [DEMO, OTHER], results: run.results, milliseconds: {}, triage, comparison: compare(run, run), changes: changedRules(findings, findings), verdictChanges: changedVerdicts(was, triage),
    });
    expect(markdown).toContain('No rule reports anything more or less.\n\n## Verdicts removed or changed since the base branch (2)');
    expect(markdown).toContain('- false-alarm, now removed: `demo/x` at owner/demo/src/a.ts:2');
    expect(markdown).toContain('- false-alarm, now true: `demo/x` at owner/demo/src/a.ts:3');
  });

  it('shows what came and went since the base branch, by verdict', () => {
    const lost = base[1] as Location;
    const fresh = location(9);
    const left = { ...location(5), rule: 'demo/left' };
    const triage = [entry(base[0] as Location, ['true', 'true']), entry(lost, ['false-alarm', 'false-alarm'])];
    const run = now([base[0] as Location, fresh]);
    const from = record({ results: [result('owner/demo', [...base, left]), result('owner/other', others)], rules: ['demo/left', 'demo/x'] }, null);
    const to = record({ ...run, triage }, null);
    const render = (changes: ReturnType<typeof changedRules> | null): string =>
      renderPrecisionMarkdown({ baseline: to.baseline, projects: [DEMO, OTHER], results: run.results, milliseconds: {}, triage, comparison: compare(run, { ...run, triage }), changes });
    const markdown = render(changedRules(from.findings, to.findings));
    expect(markdown).toContain('| `demo/x` | 3 | 3 | 1 (1 false-alarm) | 1 (1 not judged) | 50% | 100% |');
    expect(markdown).toContain('| `demo/left` (left `recommended`) | 1 | 0 | 1 (1 not judged) | 0 | - | - |');
    expect(markdown).toContain('- not judged: `demo/x` at owner/demo/src/a.ts:10');
    expect(markdown).toContain('- false-alarm: `demo/x` at owner/demo/src/a.ts:3');
    expect(render(changedRules(to.findings, to.findings))).toContain('No rule reports anything more or less.');
    expect(markdown).not.toContain('Verdicts removed');
    expect(render(null)).not.toContain('Changes since the base branch');
  });

  it('renders one row per rule with findings, with no raw markup from a project', () => {
    const run = now(base, { crashes: [{ rule: 'demo/x', path: 'src/<b>|.ts', message: 'a\n[x](http://e)' }] });
    const current = record(run, null);
    const markdown = renderPrecisionMarkdown({
      baseline: current.baseline, projects: [DEMO, OTHER], results: run.results, milliseconds: { 'demo/x': 10 }, triage: [entry(base[0] as Location, ['true', 'false-alarm'])], comparison: compare(before, run),
    });
    expect(markdown).toContain('| `demo/x` | 3 | 3 |');
    expect(markdown).toContain('no person reviewed them, and the two judges agreed on 0%');
    expect(markdown).toContain('src/\\<b\\>\\|.ts: a \\[x\\](http://e)');
  });
});

describe('the committed record', () => {
  const read = <T,>(name: string): T => JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'precision', name), 'utf8')) as T;

  it('agrees with the manifest and with itself', () => {
    const baseline = read<PrecisionBaseline>('baseline.json');
    const findings = read<RecordedFindings>('findings.json');
    const manifest = readPrecisionManifest(join(REPO_ROOT, 'bench', 'precision', 'manifest.json'));
    expect(Object.entries(baseline.projects).map(([repo, p]) => [repo, p.commit]).sort()).toEqual(manifest.map((p) => [p.repo, p.commit]).sort());
    const all = locations(findings);
    expect(all).toHaveLength(baseline.totals.findings);
    expect(new Set(all.map((l) => l.key)).size).toBe(all.length);
    expect(readFileSync(join(REPO_ROOT, 'bench', 'precision', 'findings.json'), 'utf8')).toBe(serialize(findings));
  });
});

describe('the committed record and the floor', () => {
  const { rules } = JSON.parse(readFileSync(join(REPO_ROOT, 'bench', 'precision', 'baseline.json'), 'utf8')) as PrecisionBaseline;

  it('has no rule under the floor', () => {
    expect(Object.keys(rules).filter((rule) => needsIssue(rules[rule] as VerdictCounts))).toEqual([]);
  });

  it('has a verdict for every rule with findings', () => {
    expect(Object.entries(rules).filter(([, r]) => r.findings > 0 && r.decided + r.debatable === 0).map(([rule]) => rule)).toEqual([]);
  });
});

describe('the precision container', () => {
  it('has no network and one writable mount', () => {
    const args = offlineContainerArgs({
      image: 'oven/bun:pinned', marker: 'M', user: null, repoRoot: '/r', sources: { source: '/c', target: '/precision/sources' }, out: { source: '/o', target: '/precision/out' }, tmpMegabytes: 256, command: ['bun', 'x'],
    });
    expect(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2)).toEqual(['--network', 'none']);
    expect(args).toContain('/tmp:rw,noexec,nosuid,size=256m');
    expect(args.filter((arg) => arg.startsWith('type=bind,') && !arg.endsWith(',readonly'))).toEqual(['type=bind,source=/o,target=/precision/out']);
    expect(args.slice(-3)).toEqual(['oven/bun:pinned', 'bun', 'x']);
  });

  it('names a CLI that exists', () => {
    expect(existsSync(join(REPO_ROOT, 'bench', 'src', 'precision', 'cli.ts'))).toBe(true);
  });
});
