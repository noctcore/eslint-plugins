import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildRecord, type Location, type PrecisionRecord } from '../src/precision/baseline';
import { verdictsByKey } from '../src/precision/changes';
import { readIndex } from '../src/precision/fetch';
import { lintFiles, lintProject, materialize, type ProjectResult } from '../src/precision/lint';
import { canSample, dealFiles, findingsOfResults, knownFindings, lintTasks, MAX_PROCESSES, processesFor, renderRuleCheck, type FileTask } from '../src/precision/rule-check';
import { loadSelectedRules, precisionRules, RuleSelectionError } from '../src/precision/rules';
import { cached, DEMO, entry, location, pluginOf, projectNamed, reportIdentifiers, scratch } from './precision-helpers';
import { SHA } from './tar-fixture';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

function recordOf(found: readonly Location[], rules = ['demo/x'], commit = SHA): PrecisionRecord {
  const project = projectNamed('owner/demo', commit);
  const result: ProjectResult = {
    repo: DEMO.repo, commit, files: 1, lines: 1, productionLines: 1, skipped: {}, parseFailures: [], crashes: [], findings: found.map((l) => ({ ...l, message: 'm' })),
  };
  return buildRecord({ projects: [project], results: [result], rules, notMeasured: [], triage: [], committed: null });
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
});

describe('sampling from a check', () => {
  it('takes only a check of every file with the default options', () => {
    const run = { rules: ['demo/x'], options: [], full: true, projects: {}, findings: [] };
    expect(canSample(run, 'demo/x')).toBe(true);
    expect(canSample(run, 'demo/y')).toBe(false);
    expect(canSample({ ...run, full: false }, 'demo/x')).toBe(false);
    expect(canSample({ ...run, options: [{}] }, 'demo/x')).toBe(false);
  });
});

describe('the report of a check', () => {
  const [kept, alarm, lost, fresh, returned] = [1, 2, 3, 4, 5].map((n) => location(n)) as [Location, Location, Location, Location, Location];
  const triage = [entry(kept, ['true', 'true']), entry(alarm, ['false-alarm', 'false-alarm']), entry(lost, ['true', 'true']), entry(returned, ['false-alarm', 'false-alarm'])];
  const render = (now: readonly Location[], full = false, before: readonly Location[] = [kept, alarm, lost]): string =>
    renderRuleCheck({ rules: ['demo/x'], full, before, now, verdicts: verdictsByKey(triage), textOf: (l) => `  line ${l.line}` }).join('\n');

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

  it('says when the rule is under the floor, and after a full run what is still to be judged', () => {
    const alarms = [11, 12, 13].map((n) => location(n));
    const verdicts = verdictsByKey(alarms.map((l) => entry(l, ['false-alarm', 'false-alarm'])));
    const lines = (full: boolean): string => renderRuleCheck({ rules: ['demo/x'], full, before: [], now: [...alarms, fresh], verdicts, textOf: () => '' }).join('\n');
    expect(lines(true)).toContain('Under the 80% a rule in `recommended` needs.');
    expect(lines(true)).toContain('1 findings of its sample have no verdict: bun run bench:precision sample --rule demo/x');
    expect(lines(false)).not.toContain('sample --rule');
  });

  it('cuts a long list and says so', () => {
    const many = Array.from({ length: 60 }, (_, i) => location(100 + i));
    expect(render(many, false, [])).toContain('... and 20 more');
  });
});
