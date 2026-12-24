import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildRecord, type Location, type PrecisionRecord } from '../src/precision/baseline';
import { verdictsByKey } from '../src/precision/changes';
import { fetchedLine, readIndex } from '../src/precision/fetch';
import { lintFiles, lintProject, materialize, type FilesResult, type ProjectResult } from '../src/precision/lint';
import { canSample, checkCoverage, dealFiles, findingsOfResults, knownFindings, lintTasks, MAX_PROCESSES, processesFor, renderProblems, renderRuleCheck, type CheckCoverage, type CoverageInput, type FileTask, type RuleCheckRun } from '../src/precision/rule-check';
import { loadSelectedRules, precisionRules, RuleSelectionError } from '../src/precision/rules';
import { cached, DEMO, entry, location, pluginOf, projectNamed, reportIdentifiers, scratch } from './precision-helpers';
import { SHA } from './tar-fixture';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

function recordOf(found: readonly Location[], rules = ['demo/x'], commit = SHA, unparsed: readonly string[] = [], files = 1): PrecisionRecord {
  const project = projectNamed('owner/demo', commit);
  const result: ProjectResult = {
    repo: DEMO.repo, commit, files, lines: 1, productionLines: 1, skipped: {}, parseFailures: unparsed.map((path) => ({ path, message: 'm' })), crashes: [], findings: found.map((l) => ({ ...l, message: 'm' })),
  };
  return buildRecord({ projects: [project], results: [result], rules, notMeasured: [], triage: [], committed: null });
}

function runOf(findings: readonly Location[], overrides: Partial<RuleCheckRun> = {}): RuleCheckRun {
  return { rules: ['demo/x'], options: [], complete: true, projects: {}, findings, ...overrides };
}

describe('the rules a check lints with', () => {
  it('turns on only the named rules, in a preset or not, with their options', () => {
    const plugin = { ...pluginOf({ on: reportIdentifiers, off: reportIdentifiers }), recommended: new Set(['on']) };
    const { config, rules } = precisionRules([plugin], { rules: ['demo/off'], options: [{ a: 1 }] });
    expect(rules).toEqual(['demo/off']);
    expect(config[0]?.rules).toEqual({ 'noctcore-demo/off': ['error', { a: 1 }] });
    expect(precisionRules([plugin]).rules).toEqual(['demo/on']);
  });

  it('refuses a plugin, a rule or an option that does not exist, before anything is linted', async () => {
    const load = (rule: string, options: unknown[] = []): Promise<unknown> => loadSelectedRules(REPO_ROOT, { rules: [rule], options });
    await expect(load('nope/x')).rejects.toThrow(/no plugin called nope/u);
    await expect(load('../x')).rejects.toThrow(RuleSelectionError);
    await expect(load('contracts/nope')).rejects.toThrow(/no rule called contracts\/nope/u);
    await expect(load('contracts/toString')).rejects.toThrow(/no rule called/u);
    await expect(load('react/no-prop-drilling', [{ nope: 1 }])).rejects.toThrow(RuleSelectionError);
    // Left out of `recommended`, and with options.
    await expect(load('monorepo/no-deep-package-imports')).resolves.toMatchObject({ rules: ['monorepo/no-deep-package-imports'] });
    await expect(load('react/no-prop-drilling', [{ maxForwarded: 9 }])).resolves.toBeDefined();
  });
});

describe('linting a share of the files', () => {
  it('finds what the whole run finds, with the same keys, when the files are dealt out', async () => {
    const root = await cached({ 'src/a.ts': 'one;\none;\n', 'src/b.ts': 'two;\n', 'src/c.ts': 'three;\n', 'package.json': '{}' });
    const rules = precisionRules([pluginOf({ 'all-names': reportIdentifiers })]);
    const whole = lintProject(DEMO, root, scratch(), rules) as ProjectResult;
    const index = readIndex(root, DEMO);
    if (index === null) throw new Error('not cached');
    const cwd = materialize(DEMO, root, scratch(), index);
    expect(readdirSync(cwd).sort()).toEqual(['.git', 'package.json', 'src']);
    const parts = dealFiles([{ repo: DEMO.repo, cwd, paths: index.sources }], 2);
    expect(parts.map((part) => part.flatMap((task) => task.paths))).toEqual([['src/a.ts', 'src/c.ts'], ['src/b.ts']]);
    const found = findingsOfResults(parts.flatMap((part) => lintTasks(part, rules)));
    expect(found).toEqual(whole.findings.map(({ key, rule, path, line }) => ({ key, project: DEMO.repo, rule, path, line })));
    expect(lintFiles(DEMO.repo, cwd, ['src/b.ts'], rules)).toMatchObject({ files: 1, lines: 1 });
  });

  it('deals every file once and drops empty shares', () => {
    const task = (repo: string, count: number): FileTask => ({ repo, cwd: `/${repo}`, paths: Array.from({ length: count }, (_, i) => `${repo}${i}`) });
    const parts = dealFiles([task('a', 5), task('b', 1), task('c', 3)], 3);
    expect(parts.map((part) => part.flatMap((t) => t.paths).length)).toEqual([3, 3, 3]);
    expect(parts.flat().flatMap((t) => t.paths).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'b0', 'c0', 'c1', 'c2']);
    expect(parts.flat().every((t) => t.paths.length > 0 && t.cwd === `/${t.repo}`)).toBe(true);
  });

  it('lints few files in one process, and never uses every core', () => {
    expect(processesFor(20, 8)).toBe(1);
    expect(processesFor(0, 8)).toBe(1);
    expect(processesFor(11_000, 16)).toBe(MAX_PROCESSES);
    expect(processesFor(11_000, 3)).toBe(2);
    expect(processesFor(11_000, 1)).toBe(1);
  });
});

describe('what is known of a rule', () => {
  const known = (rules: string[], record: PrecisionRecord | null, triage: Parameters<typeof knownFindings>[3] = []): ReturnType<typeof knownFindings> =>
    knownFindings(rules, [DEMO], record, triage);

  it('compares a recorded rule with the record, and also lints where a verdict is', () => {
    const silenced = entry(location(7, DEMO.repo, 'src/b.ts'), ['false-alarm', 'false-alarm']);
    const { before, places, unknown } = known(['demo/x'], recordOf([location(1)]), [silenced]);
    expect(before.map((l) => l.key)).toEqual([location(1).key]);
    expect(places.map((l) => l.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(unknown).toEqual([]);
  });

  it('compares a rule the record does not hold with its judged findings', () => {
    const judged = entry({ ...location(7), rule: 'demo/opt-in' }, ['true', 'true']);
    expect(known(['demo/opt-in'], recordOf([location(1)]), [judged]).before.map((l) => l.key)).toEqual([judged.key]);
  });

  it('names the rules nothing is known of, and trusts no line of another commit', () => {
    expect(known(['demo/x', 'demo/new'], recordOf([location(1)])).unknown).toEqual(['demo/new']);
    expect(known(['demo/x'], null).unknown).toEqual(['demo/x']);
    const moved = 'b'.repeat(40);
    expect(known(['demo/x'], recordOf([location(1)], ['demo/x'], moved), [entry(location(2), ['true', 'true'], { commit: moved })])).toMatchObject({ before: [], places: [], unknown: ['demo/x'] });
  });

  it('forgets a verdict in a file the manifest leaves out, but not a recorded finding there', () => {
    const without = [{ ...DEMO, exclude: ['src/b.ts'] }];
    const inB = location(7, DEMO.repo, 'src/b.ts');
    const optIn = ['true', 'false-alarm'].map((verdict, n) => entry({ ...location(n, DEMO.repo, n === 0 ? 'src/a.ts' : 'src/b.ts'), rule: 'demo/opt-in' }, [verdict, verdict] as ['true', 'true']));
    const left = knownFindings(['demo/opt-in'], without, recordOf([location(1)]), optIn);
    expect(left.before.map((l) => l.path)).toEqual(['src/a.ts']);
    expect(left.places.map((l) => l.path)).toEqual(['src/a.ts']);
    // Its only verdict is gone with the file, so nothing says where to look.
    expect(knownFindings(['demo/opt-in'], without, null, optIn.slice(1))).toEqual({ before: [], places: [], unknown: ['demo/opt-in'] });
    // The record is out of date until it is written again.
    expect(knownFindings(['demo/x'], without, recordOf([inB]), []).before.map((l) => l.path)).toEqual(['src/b.ts']);
  });
});

describe('sampling from a check', () => {
  it('takes only a check of every file with the default options', () => {
    const run = runOf([]);
    expect(canSample(run, 'demo/x')).toBe(true);
    expect(canSample(run, 'demo/y')).toBe(false);
    expect(canSample({ ...run, complete: false }, 'demo/x')).toBe(false);
    expect(canSample({ ...run, options: [{}] }, 'demo/x')).toBe(false);
  });
});

describe('what a check really linted', () => {
  const RULES = precisionRules([pluginOf({ 'all-names': reportIdentifiers })]);
  const lint = async (files: Record<string, string>): Promise<FilesResult[]> => {
    const root = await cached(files);
    return [lintProject(DEMO, root, scratch(), RULES) as ProjectResult];
  };
  const recorded = (path: string, commit = SHA): PrecisionRecord => recordOf([], [], commit, [path]);
  const coverage = (results: readonly FilesResult[], record: PrecisionRecord | null, overrides: Partial<CoverageInput> = {}): CheckCoverage =>
    checkCoverage({ results, chosen: [{ project: DEMO, paths: ['src/a.ts'] }], full: false, before: [], record, ...overrides });

  it('counts only the files that parse, and fails on one the record does not list', async () => {
    const results = await lint({ 'src/a.ts': 'one;\n', 'src/bad.ts': 'const = = ;\n' });
    const failed = { linted: 1, knownUnparsed: 0, problems: [expect.stringMatching(/^parse failure: owner\/demo\/src\/bad\.ts: 1: /u)] };
    expect(coverage(results, recorded('src/other.ts'))).toEqual(failed);
    expect(coverage(results, recorded('src/bad.ts', 'b'.repeat(40)))).toEqual(failed);
    expect(coverage(results, null)).toEqual(failed);
    expect(coverage(results, recorded('src/bad.ts'))).toEqual({ linted: 1, knownUnparsed: 1, problems: [] });
  });

  it('fails when no file was linted, even when each failure is known', async () => {
    const results = await lint({ 'src/bad.ts': 'const = = ;\n' });
    expect(coverage(results, recorded('src/bad.ts'))).toEqual({ linted: 0, knownUnparsed: 1, problems: ['no file was linted'] });
    expect(coverage([], null).problems).toEqual(['no file was linted']);
  });

  it('fails when a file with a known finding is not among the files of the project', async () => {
    const results = await lint({ 'src/a.ts': 'one;\n' });
    const gone = [location(1, DEMO.repo, 'src/gone.ts'), location(2, DEMO.repo, 'src/gone.ts')];
    const problems = ['not linted: owner/demo/src/gone.ts has a known finding, but is not among the files of the project'];
    for (const full of [false, true]) {
      expect(coverage(results, recordOf(gone), { before: [location(3), ...gone], full }).problems).toEqual(problems);
      expect(coverage(results, recordOf([location(3)]), { before: [location(3)], full }).problems).toEqual([]);
    }
  });

  it('fails when a check of every file has fewer than the record says, at the same commit', async () => {
    const results = await lint({ 'src/a.ts': 'one;\n' });
    const twoFiles = (commit = SHA): PrecisionRecord => recordOf([], [], commit, [], 2);
    expect(coverage(results, twoFiles(), { full: true }).problems).toEqual(['fewer files linted: owner/demo had 2, now 1, at the same commit']);
    expect(coverage(results, twoFiles(), { full: false }).problems).toEqual([]);
    expect(coverage(results, twoFiles('b'.repeat(40)), { full: true }).problems).toEqual([]);
    expect(coverage(results, null, { full: true }).problems).toEqual([]);
  });

  it('names the problems, and cuts a long list', () => {
    expect(renderProblems(['no file was linted'])).toEqual(['The check failed: 1 problem(s), and what the rules would report there is missing above.', '  no file was linted']);
    expect(renderProblems(Array.from({ length: 60 }, (_, i) => `p${i}`)).at(-1)).toBe('  ... and 20 more');
  });

  it('fails on a rule that threw', () => {
    const crashed: FilesResult = { repo: DEMO.repo, files: 1, lines: 1, productionLines: 1, parseFailures: [], findings: [], crashes: [{ rule: 'demo/x', path: 'src/a.ts', message: 'boom' }] };
    expect(coverage([crashed], null).problems).toEqual(['crash: demo/x threw on owner/demo/src/a.ts: boom']);
  });
});

describe('the report of a check', () => {
  const [kept, alarm, lost, fresh, returned] = [1, 2, 3, 4, 5].map((n) => location(n)) as [Location, Location, Location, Location, Location];
  const triage = [entry(kept, ['true', 'true']), entry(alarm, ['false-alarm', 'false-alarm']), entry(lost, ['true', 'true']), entry(returned, ['false-alarm', 'false-alarm'])];
  const render = (now: readonly Location[], before: readonly Location[] = [kept, alarm, lost]): string =>
    renderRuleCheck({ run: runOf(now, { complete: false }), recorded: new Set(), before, verdicts: verdictsByKey(triage), textOf: (l) => `  line ${l.line}` }).join('\n');

  it('says what stayed, went quiet and is new, by verdict', () => {
    const text = render([kept, alarm, fresh, returned]);
    expect(text).toContain('demo/x: 3 before, 4 now');
    expect(text).toContain('stayed      2 (1 true, 1 false-alarm)');
    expect(text).toContain('went quiet  1 (1 true)');
    expect(text).toContain('new         2 (1 false-alarm, 1 not judged)');
    expect(text).toContain('precision   1 of 3 (33%), before 2 of 3 (67%)');
    expect(text).toContain(`True findings that went quiet (1):\n    ${lost.key} owner/demo/src/a.ts:4  line 4\n      true: Read the code.`);
    expect(text).toContain(`New findings (2):\n    ${fresh.key} owner/demo/src/a.ts:5  line 5`);
    expect(text).toContain(`False alarms that stayed (1):\n    ${alarm.key}`);
    expect(text).not.toContain('Under the 80%');
  });

  it('still names a finding whose file is no longer in the cache', async () => {
    const root = await cached({ 'src/a.ts': 'one;\n  two;\n' });
    const [here, gone] = [location(1), location(2, DEMO.repo, 'src/gone.ts')];
    const lines = renderRuleCheck({ run: runOf([]), recorded: new Set(), before: [here, gone], verdicts: new Map(), textOf: (l) => fetchedLine(root, DEMO, l) });
    expect(lines).toContain(`    ${here.key} owner/demo/src/a.ts:2  two;`);
    expect(lines).toContain(`    ${gone.key} owner/demo/src/gone.ts:3  (not in the cache)`);
  });

  it('says when the rule is under the floor', () => {
    const alarms = [11, 12, 13].map((n) => location(n));
    const verdicts = verdictsByKey(alarms.map((l) => entry(l, ['false-alarm', 'false-alarm'])));
    const lines = renderRuleCheck({ run: runOf(alarms), recorded: new Set(), before: [], verdicts, textOf: () => '' });
    expect(lines).toContain('  Under the 80% a rule in `recommended` needs.');
  });

  it('names `sample` only where it would show the findings of this check', () => {
    const hint = (overrides: Partial<RuleCheckRun> = {}, recorded: string[] = [], before: readonly Location[] = []): string | undefined =>
      renderRuleCheck({ run: runOf([kept, fresh], overrides), recorded: new Set(recorded), before, verdicts: verdictsByKey(triage), textOf: () => '' }).find((line) => line.includes('sample --rule'));
    const command = 'bun run bench:precision sample --rule demo/x';
    expect(hint()).toBe(`  1 findings of its sample have no verdict: ${command}`);
    expect(hint({ complete: false })).toBeUndefined();
    expect(hint({ options: [{}] })).toBeUndefined();
    // A recorded rule is sampled from the record, so what changed has to be written there first.
    expect(hint({}, ['demo/x'], [kept, fresh])).toBe(`  1 findings of its sample have no verdict: ${command}`);
    for (const before of [[kept], [kept, fresh, lost]]) {
      expect(hint({}, ['demo/x'], before)).toBe(`  1 findings of its sample have no verdict: record what changed with bun run bench:precision --update, then ${command}`);
    }
  });

  it('cuts a long list and says so', () => {
    const many = Array.from({ length: 60 }, (_, i) => location(100 + i));
    expect(render(many, [])).toContain('... and 20 more');
  });
});
