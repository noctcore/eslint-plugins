import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { alertLines, allCases, corpusCases, NEAR_LINES, type CompareCase } from '../src/compare/cases';
import { CLASSES, classesOf, cwesInTags, RULE_CWES } from '../src/compare/classes';
import {
  advisorySource, answerKeyPath, cacheDigest, corpusSource, fetchCodeqlBundle, fetchSemgrepRules, inputFiles, parseAnswerKey, parseInputs, readInputs, semgrepRulesPath, sourcesDigest, writeSources,
  type CompareInputs,
} from '../src/compare/inputs';
import { communitySetups, lintSources, ourSetups } from '../src/compare/lint';
import { buildReport, renderMarkdown } from '../src/compare/report';
import { notifiedFiles, readSarif, sourcePath } from '../src/compare/sarif';
import { findDisagreements, KINDS, parseTriage, scoreTool, tabulate, type Kind } from '../src/compare/score';
import { codeqlArgs, codeqlResult, ifItRead, semgrepArgs, semgrepErrors, semgrepResult, semgrepRuleName, type ColumnId, type StoredResult, type ToolResult } from '../src/compare/tools';
import { loadCorpus } from '../src/corpus';
import type { Fetcher } from '../src/download';
import { readManifest } from '../src/replay/manifest';
import { archive } from './tar-fixture';

const REPO_ROOT = join(import.meta.dirname, '..', '..');
const BENCH = join(REPO_ROOT, 'bench');
const CORPUS = join(BENCH, 'corpus');
const INPUTS: CompareInputs = readInputs(join(BENCH, 'compare', 'inputs.json'));
const MANIFEST = readManifest(join(BENCH, 'advisories', 'manifest.json'));

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'noctcore-compare-'));
}

function tool(column: ColumnId, overrides: Partial<ToolResult> = {}): ToolResult {
  return {
    column,
    version: '1',
    setup: 'a test',
    rules: 1,
    covers: CLASSES.map((c) => c.id),
    findings: [],
    unmapped: {},
    filesRead: 1,
    unread: [],
    unparsed: [],
    unfinished: [],
    ...overrides,
  };
}

const notification = (id: string, uri: string) => ({ descriptor: { id }, locations: [{ physicalLocation: { artifactLocation: { uri } } }] });

const SOURCES = 'the digest of what every tool was given';
const stored = (results: readonly ToolResult[], sources = SOURCES): StoredResult[] => results.map((result) => ({ ...result, sources }));

const ssrf = (file: string, line: number): ToolResult['findings'][number] => ({ rule: 'r', file, line, column: 1, classes: ['ssrf'] });
const labelled = (line: number, id = `a:${line}`): CompareCase => ({ id, set: 'codeql', classId: 'ssrf', flaw: true, target: { file: 'a.js', line } });
const whole = (id: string, flaw: boolean): CompareCase => ({ id, set: 'benchproctor', classId: 'ssrf', flaw, target: { regions: [{ file: `${id}.js`, holds: () => true }] } });

describe('classes', () => {
  it.each([
    [['external/cwe/cwe-079', 'security'], [79]],
    [['CWE-78: Improper Neutralization of Special Elements used in an OS Command'], [78]],
    [['cwe-1004', 'CWE-0614', 7, null], [1004, 614]],
    [['external/owasp/a03:2021', 'xcwe-79x'], []],
  ])('reads the CWE numbers of %j', (tags, cwes) => {
    expect(cwesInTags(tags)).toEqual(cwes);
  });

  it('puts the members of a CWE family in one class, and any other CWE in none', () => {
    expect(classesOf([88])).toEqual(['command-injection']);
    expect(classesOf([116, 73, 23])).toEqual(['path-traversal', 'xss']);
    expect(classesOf([89, Number.NaN])).toEqual([]);
  });
});

describe('the SARIF reader', () => {
  const at = (uri: string, startLine: number, startColumn?: number): unknown[] => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine, startColumn } } }];
  const read = (run: unknown, options = {}): ReturnType<typeof readSarif> => readSarif({ runs: [run] } as never, { root: '/src', ...options });

  it('reads the ESLint shape: rule ids on the results, tags on the driver', () => {
    const log = read({
      tool: { driver: { rules: [{ id: 'p/shell', properties: { tags: ['security', 'external/cwe/cwe-078'] } }] } },
      results: [{ ruleId: 'p/shell', ruleIndex: 0, message: { text: 'a text' }, locations: at('open/a%5B1%5D.js', 4, 7) }],
    });
    expect(log).toEqual({
      rules: 1,
      covers: ['command-injection'],
      findings: [{ rule: 'p/shell', file: 'open/a[1].js', line: 4, column: 7, classes: ['command-injection'] }],
      unmapped: {},
    });
  });

  it('reads the Semgrep shape: long CWE tags, a rule id built from its folders, no message kept', () => {
    const log = read(
      {
        tool: { driver: { rules: [{ id: 'rules.javascript.x.redirect', help: { text: 'their text' }, properties: { tags: ["CWE-601: URL Redirection to Untrusted Site ('Open Redirect')", 'LOW CONFIDENCE'] } }] } },
        results: [{ ruleId: 'rules.javascript.x.redirect', message: { text: 'their text' }, locations: at('open/a.js', 2) }],
      },
      { ruleName: semgrepRuleName },
    );
    expect(log.findings).toEqual([{ rule: 'javascript.x.redirect', file: 'open/a.js', line: 2, column: 1, classes: ['open-redirect'] }]);
    expect(JSON.stringify(log)).not.toContain('their text');
  });

  it('reads the CodeQL shape: rules in an extension, a result without ruleId or ruleIndex', () => {
    const rules = [{ id: 'js/other', properties: { tags: ['external/cwe/cwe-400'] } }, { id: 'js/request-forgery', properties: { tags: ['external/cwe/cwe-918'] } }];
    const log = read({
      tool: { driver: { name: 'CodeQL', rules: [] }, extensions: [{ name: 'codeql/javascript-queries', rules }] },
      results: [
        { rule: { index: 1, toolComponent: { index: 0 } }, locations: at('file:///src/open/a.js', 9, 3) },
        { rule: { id: 'js/other', index: 0, toolComponent: { index: 0 } }, locations: at('open/a.js', 1) },
      ],
    });
    expect(log.rules).toBe(2);
    expect(log.findings).toEqual([{ rule: 'js/request-forgery', file: 'open/a.js', line: 9, column: 3, classes: ['ssrf'] }]);
    expect(log.unmapped).toEqual({ 'js/other': 1 });
  });

  it('names a class as covered when a rule for it ran and reported nothing', () => {
    expect(read({ results: [] }, { rulesRun: [{ id: 'p/cookies', properties: { tags: ['CWE-614'] } }] })).toMatchObject({ rules: 1, covers: ['cookie-flags'] });
  });

  it('adds the hand-written CWEs to what a rule declares', () => {
    const id = 'rules.javascript.express.security.audit.express-cookie-session-no-secure';
    expect(read({ tool: { driver: { rules: [{ id, properties: { tags: ['CWE-522: x'] } }] } }, results: [] }, { ruleName: semgrepRuleName }).covers).toEqual(['cookie-flags']);
  });

  it('refuses a result that names no rule', () => {
    expect(() => read({ results: [{ locations: at('a.js', 1) }] })).toThrow('names no rule');
  });

  it('lists the files a notification points at, once each', () => {
    const log = { runs: [{ invocations: [{ toolExecutionNotifications: [notification('read', 'b.js'), notification('read', 'a.js'), notification('read', 'b.js'), notification('error', 'c.js')] }] }] };
    expect(notifiedFiles(log, 'read', '/src')).toEqual(['a.js', 'b.js']);
  });

  it.each([['/src/open/a.js'], ['file:///src/open/a.js'], ['./open/a.js'], ['open/a.js']])('finds %s under the sources folder', (uri) => {
    expect(sourcePath(uri, '/src')).toBe('open/a.js');
  });
});

describe('matching', () => {
  const hits = (cases: CompareCase[], findings: ToolResult['findings'], covers = tool('ours').covers): (boolean | null)[] => {
    const { answers } = scoreTool(tool('ours', { findings, covers }), cases);
    return cases.map((c) => answers.get(c.id) ?? null);
  };

  it.each([
    [8, true],
    [10, true],
    [12, true],
    [7, false],
    [13, false],
  ])('a finding on line %i answers a label on line 10: %s', (line, hit) => {
    expect(hits([labelled(10)], [ssrf('a.js', line)])).toEqual([hit]);
  });

  it('one finding answers the nearest label, not every label around it', () => {
    expect(hits([labelled(10), labelled(11), labelled(12)], [ssrf('a.js', 11)])).toEqual([false, true, false]);
    expect(hits([labelled(10), labelled(12)], [ssrf('a.js', 11)])).toEqual([true, true]);
  });

  // Our label is on line 18 (a cookie option) and line 11 (a variable); other tools report the call around it, or where the text is sent.
  // The last one has a label at each end of one flow, and other tools report one end.
  it.each([
    ['cookie-flags/express-session-config.vuln.js', 10, 'cookie-flags'],
    ['server-side-xss/node-report-concat.vuln.ts', 17, 'xss'],
    ['server-side-xss/express-react-search.vuln.tsx', 8, 'xss'],
  ] as const)('a vulnerable file of our corpus is one case, answered from anywhere in it: %s', (name, line, classId) => {
    const cases = corpusCases(CORPUS).filter((c) => c.id.startsWith(`corpus/${name}`));
    const finding = { ...ssrf(`open/corpus/security/${name}`, line), classes: [classId] };
    expect(hits(cases, [finding])).toEqual([true]);
    expect(hits(cases, [{ ...finding, classes: ['ssrf'] }])).toEqual([false]);
  });

  it('another class or another file does not answer', () => {
    expect(hits([labelled(10)], [{ ...ssrf('a.js', 10), classes: ['xss'] }, ssrf('b.js', 10)])).toEqual([false]);
  });

  it('a class without a rule has no answer and no score', () => {
    expect(hits([labelled(10)], [], ['xss'])).toEqual([null]);
    const none = tool('community', { covers: ['xss'] });
    expect(tabulate([labelled(10)], new Map([['community', scoreTool(none, [labelled(10)])]]))[0]?.cells.community).toBeNull();
  });

  it('CodeQL has no answer for an advisory it may not be run on', () => {
    const restricted: CompareCase = { ...whole('x', true), set: 'advisories-restricted' };
    expect(scoreTool(tool('codeql'), [restricted]).answers.get('x')).toBeNull();
    expect(scoreTool(tool('semgrep'), [restricted]).answers.get('x')).toBe(false);
  });

  it('a file the tool did not read has no answer, and neither has a case that spans it', () => {
    const inLine: CompareCase = labelled(10);
    const spanning: CompareCase = { ...whole('x', true), target: { regions: ['b.js', 'a.js'].map((file) => ({ file, holds: () => true })) } };
    const { answers } = scoreTool(tool('codeql', { unread: ['a.js'], findings: [ssrf('b.js', 1)] }), [inLine, spanning, whole('b', true)]);
    expect([...answers.values()]).toEqual([null, null, true]);
  });

  it('counts the four outcomes and J', () => {
    const cases = [whole('v1', true), whole('v2', true), whole('s1', false), whole('s2', false)];
    const result = tool('ours', { findings: [ssrf('v1.js', 1), ssrf('v2.js', 1), ssrf('s1.js', 1)] });
    expect(tabulate(cases, new Map([['ours', scoreTool(result, cases)]]))).toEqual([
      { set: 'benchproctor', classId: 'ssrf', cells: { ours: { tp: 2, fn: 0, fp: 1, tn: 1, j: 0.5, unlabelled: 0 } } },
    ]);
  });

  it('counts findings near no mark in the CodeQL tests, of the class the folder tests', () => {
    const file = 'open/codeql/CWE-918/a.js';
    const label: CompareCase = { id: 'q', set: 'codeql', classId: 'ssrf', flaw: true, target: { file, line: 5 } };
    const xss = { ...ssrf(file, 40), classes: ['xss'] as const };
    const { unlabelled } = scoreTool(tool('ours', { findings: [ssrf(file, 5), ssrf(file, 20), ssrf('open/codeql/CWE-918/none.js', 1), xss] }), [label]);
    expect(Object.fromEntries(unlabelled)).toEqual({ ssrf: 2 });
  });
});

describe('disagreements', () => {
  const list = (flaw: boolean, ours: boolean, semgrep: boolean | null, codeql: boolean | null): { kinds: Kind[]; amongOthers: number } => {
    const says = (column: ColumnId, reported: boolean | null) =>
      [column, scoreTool(tool(column, { covers: reported === null ? [] : ['ssrf'], findings: reported === true ? [ssrf('x.js', 1)] : [] }), [whole('x', flaw)])] as const;
    const { listed, amongOthers } = findDisagreements([whole('x', flaw)], new Map([says('ours', ours), says('semgrep', semgrep), says('codeql', codeql)]));
    return { kinds: listed.map((d) => d.kind), amongOthers };
  };

  it.each([
    ['missed-by-us', true, false, true, false],
    ['false-alarm-by-us', false, true, true, false],
    ['only-we-catch', true, true, false, false],
    ['only-we-are-silent', false, false, true, true],
    ['label-doubt', true, false, false, false],
    ['label-doubt', false, true, true, null],
  ] as const)('%s: flaw %s, ours %s, others %s and %s', (kind, flaw, ours, semgrep, codeql) => {
    expect(list(flaw, ours, semgrep, codeql).kinds).toEqual([kind]);
  });

  it('counts, but does not list, the others differing while we match the label', () => {
    expect(list(true, true, true, false)).toEqual({ kinds: [], amongOthers: 1 });
    expect(list(true, true, true, true)).toEqual({ kinds: [], amongOthers: 0 });
  });

  it('says nothing about a case no other tool has a rule for', () => {
    expect(list(true, false, null, null)).toEqual({ kinds: [], amongOthers: 0 });
  });

  it('leaves out an entry that was looked at, and names one that no longer disagrees', () => {
    const results = [tool('ours'), tool('semgrep', { findings: [ssrf('x.js', 1), ssrf('y.js', 1)] })];
    const triage = parseTriage([
      { id: 'x#missed-by-us', decision: 'rule-issue', link: 'https://example.com/1' },
      { id: 'z#label-doubt', decision: 'label-error', link: null },
    ]);
    const report = buildReport([whole('x', true), whole('y', true)], [], stored(results), SOURCES, triage);
    expect(report.disagreements.map((d) => d.id)).toEqual(['y#missed-by-us']);
    expect(report).toMatchObject({ triaged: 1, settled: ['z#label-doubt'], absent: ['ours-recommended', 'community', 'codeql'] });
  });

  it.each([
    [{}, 'must be a list'],
    [[{ id: 'x', decision: 'rule-issue', link: null }], '"id" must be'],
    [[{ id: 'x#label-doubt', decision: 'ignore', link: null }], '"decision" must be'],
    [[{ id: 'x#label-doubt', decision: 'rule-issue', link: 'http://example.com' }], '"link" must be'],
    [Array.from({ length: 2 }, () => ({ id: 'x#label-doubt', decision: 'label-error', link: null })), 'listed twice'],
  ])('refuses the triage %j', (raw, problem) => {
    expect(() => parseTriage(raw)).toThrow(problem);
  });

  it('has a valid committed triage', () => {
    expect(parseTriage(JSON.parse(readFileSync(join(BENCH, 'compare', 'triage.json'), 'utf8')))).toBeInstanceOf(Array);
  });
});

describe('BenchProctor', () => {
  it('reads the cases of the compared classes and skips comments', () => {
    const csv = [
      '# test name,category,real vulnerability,CWE,mount form',
      'BenchmarkTest00001,cmdi,true,78,express.default_require',
      'BenchmarkTest00002,sqli,true,89,koa.default_require',
      'BenchmarkTest00003,securecookie,false,614,koa.prefixed_router',
      '',
    ].join('\n');
    expect(parseAnswerKey(csv, 'ts')).toEqual([
      { name: 'BenchmarkTest00001', file: 'testcode/benchmark_test_00001.ts', flaw: true, classId: 'command-injection' },
      { name: 'BenchmarkTest00003', file: 'testcode/benchmark_test_00003.ts', flaw: false, classId: 'cookie-flags' },
    ]);
  });

  it('refuses a line it does not understand, which could name another file', () => {
    expect(() => parseAnswerKey('BenchmarkTest../../x,cmdi,true,78,', 'js')).toThrow('not a line');
  });
});

describe('the marks of the CodeQL tests', () => {
  it.each([
    ['f(x); // $ Alert - a reason', true],
    ['f(x); // $ Source Alert[js/xss] Sink', true],
    ['<p x={y} /> {/* $ Alert */}', true],
    ['<p x={y} /> {/* $ Alert=[js/xss] */}', true],
    ['f(x); // $ MISSING: Alert - not flagged', true],
    ['f(x); // $ SPURIOUS: Alert - sanitiser not recognised', false],
    ['f(x); // $ Alert[js/xss-additional-sources-dom-test]', false],
    ['f(x); // $ Source - leads to an Alert', false],
    ['f(x); // OK - an Alert would be wrong', false],
    ['f("$ Alert");', false],
  ])('%s: %s', (line, flaw) => {
    expect(alertLines(`first();\n${line}\n`)).toEqual(flaw ? [2] : []);
  });
});

describe('the sources folder', () => {
  const root = scratch();
  const places = { corpus: CORPUS, replayCache: join(root, 'replay'), compareCache: join(root, 'cache') };
  const target = join(root, 'src');
  const entry = MANIFEST.entries.find((e) => INPUTS.advisoryLicenses[e.repo] === null);
  mkdirSync(target);
  writeFileSync(join(target, 'left-over.js'), '');
  const cached = join(places.replayCache, entry?.id ?? '', 'before', `${entry?.files[0]?.path ?? ''}.fetched`);
  mkdirSync(dirname(cached), { recursive: true });
  writeFileSync(cached, 'fetched();');
  writeSources(INPUTS, MANIFEST, places, target);

  it('holds every corpus case under its real name, without an answer and line for line', () => {
    const cases = loadCorpus(CORPUS, ['security']).categories.flatMap((c) => c.cases);
    expect(cases.length).toBeGreaterThan(400);
    for (const testCase of cases) {
      const written = readFileSync(join(target, corpusSource(testCase.file)), 'utf8');
      expect(written, testCase.file).not.toMatch(/expect:|\/\/ ok\b|@bench/u);
      expect(written.split('\n').length, testCase.file).toBe(testCase.source.split('\n').length);
    }
  });

  it('drops what an earlier run left', () => {
    expect(existsSync(join(target, 'left-over.js'))).toBe(false);
  });

  it('keeps code without an OSI-approved licence out of the folder CodeQL gets', () => {
    expect(readFileSync(join(target, advisorySource(INPUTS, entry?.repo ?? '', entry?.id ?? '', 'before', entry?.files[0]?.path ?? '')), 'utf8')).toBe('fetched();');
    expect(advisorySource(INPUTS, entry?.repo ?? '', 'GHSA-x', 'before', 'a.mts')).toBe('restricted/advisories/GHSA-x/before/a.ts');
    expect(advisorySource(INPUTS, 'electrovir/augment-vir', 'GHSA-x', 'before', 'a.ts')).toMatch(/^restricted\//u);
    expect(advisorySource(INPUTS, 'not/listed', 'GHSA-x', 'before', 'a.ts')).toMatch(/^restricted\//u);
    expect(advisorySource(INPUTS, 'koajs/koa', 'GHSA-x', 'before', 'a.ts')).toMatch(/^open\//u);
  });
});

describe('what a report was made from', () => {
  // Two suites and two tests: enough for each kind of file, without writing thousands.
  const [js, ts] = INPUTS.benchproctor.suites;
  if (js === undefined || ts === undefined) throw new Error('BenchProctor has suites');
  const small: CompareInputs = {
    ...INPUTS,
    benchproctor: { ...INPUTS.benchproctor, suites: [js, ts] },
    codeqlTests: { ...INPUTS.codeqlTests, files: ['CWE-918/a.js', 'CWE-918/package.json'] },
  };
  const manifest = { ...MANIFEST, entries: MANIFEST.entries.slice(0, 1) };

  /** A complete cache, with the files `lost` matches taken out again, and what the report would say is missing. */
  const missingWithout = (lost: RegExp): string[] => {
    const root = scratch();
    const places = { corpus: CORPUS, replayCache: join(root, 'replay'), compareCache: join(root, 'cache') };
    const target = join(root, 'src');
    const store = (path: string, content: string): void => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    };
    for (const suite of [js, ts]) store(answerKeyPath(places.compareCache, small, suite), 'BenchmarkTest00001,cmdi,true,78,x\n');
    const files = inputFiles(small, manifest, places);
    for (const file of files) store(file.cached, 'f();');
    for (const file of files.filter((f) => lost.test(f.source))) rmSync(file.cached);
    if (lost.test('answer key')) rmSync(answerKeyPath(places.compareCache, small, js));
    writeSources(small, manifest, places, target);
    return allCases(small, manifest, places, target).missing.map((m) => `${m.input}: ${m.reason}`);
  };

  it('names nothing as missing when every file is there', () => {
    expect(missingWithout(/^$/u)).toEqual([]);
  });

  it('names a helper file that was not fetched, though no case is lost', () => {
    const reason = 'not fetched: a helper file, so the cases beside it were compared without it';
    expect(missingWithout(/shared\.js$|CWE-918\/package\.json$/u)).toEqual([
      `open/benchproctor/${js.path}/testcode/shared.js: ${reason}`,
      `open/benchproctor/${ts.path}/testcode/shared.js: ${reason}`,
      `open/codeql/CWE-918/package.json: ${reason}`,
    ]);
  });

  it('names a case, a test and an advisory that were not fetched, once each', () => {
    expect(missingWithout(/test_00001|CWE-918\/a\.js$|\/before\//u).map((line) => line.replace(/^.*: /u, ''))).toEqual([
      ...Array.from({ length: 2 }, () => 'its case is left out'),
      'its marked lines are left out',
      ...(manifest.entries[0]?.files ?? []).map(() => 'its advisory is left out'),
    ]);
  });

  it('names an answer key that was not fetched, once', () => {
    expect(missingWithout(/answer key/u)).toEqual([`benchproctor/${js.path}: its answer key was not fetched, so all its cases are left out`]);
  });

  it('has a digest that a missing, renamed or changed file changes, and a second look does not', () => {
    const digestOf = (files: Record<string, string>): string => {
      const root = scratch();
      for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
      return sourcesDigest(root);
    };
    const digest = digestOf({ 'a.js': '1', 'b.js': '2' });
    expect(digestOf({ 'b.js': '2', 'a.js': '1' })).toBe(digest);
    const others: Record<string, string>[] = [{ 'a.js': '1' }, { 'a.js': '1', 'c.js': '2' }, { 'a.js': '1', 'b.js': '3' }];
    for (const files of others) expect(digestOf(files)).not.toBe(digest);
  });

  it('has a cache digest that one more file in either folder changes, also when nothing was fetched', () => {
    const root = scratch();
    const places = { corpus: CORPUS, replayCache: join(root, 'replay'), compareCache: join(root, 'cache') };
    const digests = [cacheDigest(places)];
    for (const file of [join(places.replayCache, 'a.fetched'), join(places.compareCache, 'a.fetched'), join(places.compareCache, 'b.fetched')]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'f();');
      digests.push(cacheDigest(places));
    }
    expect(new Set(digests).size).toBe(4);
    expect(cacheDigest(places)).toBe(digests.at(-1));
  });

  it('is handed on by the workflow under the digest of the files, not under a list of the code that chooses them', () => {
    const workflow = readFileSync(join(CORPUS, '..', '..', '.github', 'workflows', 'bench-compare.yml'), 'utf8');
    const key = 'key: ${{ steps.pins.outputs.key }}${{ steps.fetch.outputs.digest }}\n';
    // Where it is saved, and what the other jobs restore.
    expect(workflow.split(key)).toHaveLength(3);
  });

  it('keeps benchmark files of another commit apart', () => {
    const other = { ...INPUTS, benchproctor: { ...INPUTS.benchproctor, commit: '0'.repeat(40) } };
    expect(answerKeyPath('/cache', other, js)).not.toBe(answerKeyPath('/cache', INPUTS, js));
  });

  it('does not score a tool that was given other sources, and says so', () => {
    const given = stored([tool('ours')]);
    const report = buildReport([whole('x', true)], [], [...given, ...stored([tool('semgrep')], 'fewer files')], SOURCES, []);
    expect(report).toMatchObject({ refused: ['semgrep'], disagreements: [], absent: ['ours-recommended', 'community', 'codeql'] });
    expect(report.rows[0]?.cells.semgrep).toBeUndefined();
    expect(renderMarkdown(report, INPUTS)).toContain('| Semgrep | **ran on other sources, not scored** |');
  });
});

describe('the pinned inputs', () => {
  it('state a licence, or that there is none, for every replayed repository', () => {
    expect([...new Set(MANIFEST.entries.map((e) => e.repo))].filter((repo) => !(repo in INPUTS.advisoryLicenses))).toEqual([]);
  });

  it.each([
    ['a branch for a commit', { benchproctor: { ...INPUTS.benchproctor, commit: 'main' } }, 'benchproctor.commit'],
    ['a climbing path', { codeqlTests: { ...INPUTS.codeqlTests, files: ['../x.js'] } }, '"../x.js" must be'],
    ['an asset with a folder', { codeql: { ...INPUTS.codeql, asset: 'a/b' } }, 'codeql.asset'],
    ['a short hash', { codeql: { ...INPUTS.codeql, sha256: 'abc' } }, 'codeql.sha256'],
  ])('refuse %s', (_name, change, problem) => {
    expect(() => parseInputs({ ...INPUTS, ...change })).toThrow(problem);
  });
});

describe('the CodeQL bundle', () => {
  const bytes = Buffer.from('a bundle');
  const pinned = (sha256: string): CompareInputs => ({ ...INPUTS, codeql: { ...INPUTS.codeql, sha256 } });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const serving = (location: string): Fetcher => (url) =>
    Promise.resolve(url.host === 'github.com' ? new Response(null, { status: 302, headers: { location } }) : new Response(bytes));
  const fetched = async (inputs: CompareInputs, location: string): Promise<{ reason: string | null; written: boolean }> => {
    const target = join(scratch(), 'bundle.tar.zst');
    const reason = await fetchCodeqlBundle(inputs, target, { fetcher: serving(location), attempts: 1 });
    return { reason, written: existsSync(target) };
  };

  it('is taken from the release host when its hash is the pinned one', async () => {
    expect(await fetched(pinned(sha256), 'https://release-assets.githubusercontent.com/x')).toEqual({ reason: null, written: true });
  });

  const refusals = async (first: Fetcher): Promise<{ reason: string | null; requests: number }> => {
    let requests = 0;
    const fetcher: Fetcher = (url, init) => {
      requests++;
      return first(url, init);
    };
    const reason = await fetchCodeqlBundle(pinned(sha256), join(scratch(), 'bundle.tar.zst'), { fetcher, wait: () => Promise.resolve() });
    return { reason, requests };
  };

  it('is asked for again after a failure that says nothing about it, and a last one is a reason', async () => {
    expect(await refusals(() => Promise.resolve(new Response(null, { status: 503 })))).toEqual({ reason: 'HTTP 503 (after 3 tries)', requests: 3 });
    expect(await refusals(() => Promise.reject(new Error('ECONNRESET')))).toEqual({ reason: 'ECONNRESET (after 3 tries)', requests: 3 });
    expect(await refusals(() => Promise.resolve(new Response(null, { status: 404 })))).toEqual({ reason: 'HTTP 404', requests: 1 });
    expect(await refusals(serving('https://'))).toEqual({ reason: expect.stringContaining('not a redirect to'), requests: 1 });
  });

  it('is refused with another hash, or from another host', async () => {
    expect(await fetched(pinned('0'.repeat(64)), 'https://release-assets.githubusercontent.com/x')).toEqual({ reason: expect.stringContaining('its SHA-256 is'), written: false });
    expect(await fetched(pinned(sha256), 'https://example.com/x')).toEqual({ reason: expect.stringContaining('not a redirect to'), written: false });
    expect(await fetched(pinned(sha256), 'http://release-assets.githubusercontent.com/x')).toEqual({ reason: expect.stringContaining('not a redirect to'), written: false });
  });
});

describe('the Semgrep rules', () => {
  const unpacked = async (path: string, comment = INPUTS.semgrepRules.commit): Promise<{ reason: string | null; requests: number; files: string[] }> => {
    const rules = scratch();
    const bytes = Uint8Array.from(gzipSync(archive([{ name: 'r-1/rule', pax: { path: `r-1/${path}` }, content: 'rules: []' }], comment)));
    let requests = 0;
    const fetcher: Fetcher = () => {
      requests++;
      return Promise.resolve(new Response(bytes));
    };
    const reason = await fetchSemgrepRules(INPUTS, rules, { fetcher, wait: () => Promise.resolve() });
    const target = semgrepRulesPath(rules, INPUTS);
    return { reason, requests, files: existsSync(target) ? readdirSync(target, { recursive: true }).map(String).filter((name) => name.endsWith('.yml')) : [] };
  };

  it('are unpacked into a folder of their commit, so another pin is fetched again', async () => {
    expect(await unpacked('javascript/a.yml')).toEqual({ reason: null, requests: 1, files: [join('javascript', 'a.yml')] });
    const other = { ...INPUTS, semgrepRules: { ...INPUTS.semgrepRules, commit: '0'.repeat(40) } };
    expect(semgrepRulesPath('/rules', other)).not.toBe(semgrepRulesPath('/rules', INPUTS));
  });

  it('are refused at once for an unsafe name, and a reason never starts a line of the job log with text of the archive', async () => {
    const named = await unpacked('javascript/a\n::error::INJECTED\n.yml');
    expect(named).toEqual({ reason: expect.stringContaining('unsafe name'), requests: 1, files: [] });
    const commented = await unpacked('javascript/a.yml', 'x\n::error::INJECTED');
    expect(commented.reason).toContain('INJECTED');
    for (const { reason } of [named, commented]) expect(reason).not.toMatch(/[\r\n]/u);
  });
});

describe('the ESLint tools', () => {
  const root = scratch();
  writeFileSync(join(root, 'a.js'), ["const { exec } = require('child_process');", '/* eslint-disable */', 'module.exports = (req) => exec(`ls ${req.query.dir}`);', 'module.exports.load = (req) => fetch(req.query.url);', ''].join('\n'));
  writeFileSync(join(root, 'broken.js'), 'const = ;');

  it('match by the CWE in the SARIF log, ignore inline config, and name a file that does not parse', async () => {
    const [recommended, every] = (await ourSetups(REPO_ROOT)).map((setup) => lintSources(setup, root));
    const fetched = { rule: 'noctcore-security/no-user-controlled-fetch-url', file: 'a.js', line: 4, column: expect.any(Number), classes: ['ssrf'] };
    expect(recommended?.findings).toEqual([fetched]);
    expect(every?.findings).toEqual([{ rule: 'noctcore-security/no-shell-interpolation', file: 'a.js', line: 3, column: expect.any(Number), classes: ['command-injection'] }, fetched]);
    expect(recommended?.unparsed).toEqual(['broken.js']);
    expect(recommended?.covers).not.toContain('path-traversal');
    expect(recommended?.covers).not.toContain('command-injection');
    expect(every?.covers).toEqual(CLASSES.map((c) => c.id));
  });

  it('maps the community plugin by hand, to rules it has', async () => {
    const [setup] = await communitySetups(REPO_ROOT);
    const names = Object.keys(RULE_CWES).filter((id) => id.startsWith('security/'));
    expect(names.length).toBeGreaterThan(0);
    for (const id of names) expect(setup?.rules).toContain(id.slice('security/'.length));
    expect(setup && lintSources(setup, root)).toMatchObject({ covers: ['command-injection', 'path-traversal', 'xss'], findings: [{ rule: 'security/detect-child-process', line: 3 }] });
  });
});

describe('the errors of Semgrep', () => {
  it('tell a file it could not read from one it stopped a rule on', () => {
    expect(
      semgrepErrors([
        { type: 'Syntax error', path: './open/b.js' },
        { type: ['PartialParsing', [{ path: 'open/a.js' }]], path: 'open/a.js' },
        { type: 'Timeout', path: 'open/routes.js' },
        { type: 'Timeout', path: 'open/routes.js' },
        { type: 'Out of memory', path: 'open/c.js' },
        { type: 'Timeout' },
      ]),
    ).toEqual({ unparsed: ['open/a.js', 'open/b.js'], unfinished: ['open/c.js', 'open/routes.js'] });
  });
});

describe('the files a tool read', () => {
  const root = scratch();
  const places = { repoRoot: '/r', sources: join(root, 'src'), raw: join(root, 'raw'), rules: '/rules', codeqlBundle: '/b', codeql: '/c' };
  for (const file of ['open/test.jsx', 'open/test.ts', 'open/broken.js', 'open/types.d.ts', 'open/package.json', 'restricted/[id].ts']) {
    mkdirSync(dirname(join(places.sources, file)), { recursive: true });
    writeFileSync(join(places.sources, file), '');
  }
  mkdirSync(places.raw);

  it('CodeQL: names an open file its log does not mention', () => {
    const log = {
      runs: [
        {
          invocations: [
            {
              toolExecutionNotifications: [
                notification('js/diagnostics/successfully-extracted-files', 'open/test.ts'),
                notification('js/diagnostics/successfully-extracted-files', 'open/package.json'),
                notification('js/diagnostics/extraction-errors', 'open/broken.js'),
              ],
            },
          ],
        },
      ],
    };
    writeFileSync(join(places.raw, 'codeql.sarif'), JSON.stringify(log));
    expect(codeqlResult(places, INPUTS)).toMatchObject({ filesRead: 1, unread: ['open/test.jsx'], unparsed: ['open/broken.js'] });
  });

  it('Semgrep: names a file that is not among the scanned ones', () => {
    writeFileSync(join(places.raw, 'semgrep.sarif'), '{}');
    writeFileSync(
      join(places.raw, 'semgrep.json'),
      JSON.stringify({ paths: { scanned: ['./open/test.jsx', 'open/types.d.ts', 'restricted/[id].ts'] }, errors: [{ type: 'Syntax error', path: 'open/broken.js' }] }),
    );
    expect(semgrepResult(places, INPUTS)).toMatchObject({ filesRead: 2, unread: ['open/test.ts'], unparsed: ['open/broken.js'] });
  });
});

describe('a tool that names no file as read', () => {
  it('counts as not run', () => {
    expect(ifItRead(tool('codeql', { filesRead: 0, unread: ['a.js'] }))).toBeNull();
    expect(ifItRead(tool('codeql'))).toHaveLength(1);
  });
});

describe('the other tools', () => {
  const places = { repoRoot: '/r', sources: '/s', raw: '/o', rules: '/rules', codeqlBundle: '/b', codeql: '/c' };
  const all = [semgrepArgs(places, INPUTS), ...codeqlArgs(places)];

  it('run without network, with one writable mount', () => {
    for (const args of all) {
      expect(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2)).toEqual(['--network', 'none']);
      expect(args).toContain('--read-only');
      expect(args.filter((arg) => arg.startsWith('type=bind,') && !arg.endsWith(',readonly'))).toEqual(['type=bind,source=/o,target=/out']);
    }
  });

  it('CodeQL is given only the open sources', () => {
    for (const args of codeqlArgs(places)) expect(args.filter((arg) => arg.includes('target=/src'))).toEqual([`type=bind,source=${join('/s', 'open')},target=/src/open,readonly`]);
  });
});

describe('the report', () => {
  const cases = [...corpusCases(CORPUS), whole('x', true), whole('x-safe', false)];
  const results = [tool('ours', { findings: [ssrf('x.js', 1)] }), tool('community', { covers: ['command-injection'] }), tool('semgrep', { unfinished: ['open/routes.js'] })];
  const report = buildReport(cases, [{ input: 'benchproctor/y', reason: 'not fetched' }], stored(results), SOURCES, []);
  const markdown = renderMarkdown(report, INPUTS);

  it('says that no side is the truth, whose corpus it is, and that Semgrep is not at its best', () => {
    expect(markdown).toContain('No side is the truth here.');
    expect(markdown).toContain('We wrote these cases');
    expect(markdown).toContain('Semgrep is not shown at its best.');
  });

  it('shows a dash for a class without a rule, and names a tool that did not run and an input that is missing', () => {
    expect(markdown).toContain('| Server-side request forgery | - | 1 / 0 / 0 / 1, +100% | - | 0 / 1 / 0 / 1, 0% | - |');
    expect(markdown).toContain('| CodeQL | **did not run** |');
    expect(markdown).toContain('- `benchproctor/y`: not fetched');
    expect(report.absent).toEqual(['ours-recommended', 'codeql']);
  });

  it('says how a finding is matched, per input set, and which files a rule was cut short on', () => {
    expect(markdown).toContain('a finding of the class counts wherever it starts in it, for every tool');
    expect(markdown).toContain(`if it starts at most ${NEAR_LINES} lines from it, for every tool`);
    expect(markdown).toContain('Semgrep stopped at least one rule early, at a limit or on an error, so it may have missed something in: `open/routes.js`.');
  });

  it('names a file a tool did not read', () => {
    const skipped = buildReport(cases, [], stored([tool('codeql', { unread: ['x.js'] })]), SOURCES, []);
    expect(renderMarkdown(skipped, INPUTS)).toContain('CodeQL was given these files and did not read them, so the cases in them are not scored for it: `x.js`.');
  });

  it('says that the cases in a file a tool did not parse are still scored', () => {
    const broken = buildReport(cases, [], stored([tool('codeql', { unparsed: ['x.js'] })]), SOURCES, []);
    expect(broken.rows.find((row) => row.set === 'benchproctor')?.cells.codeql).toMatchObject({ fn: 1 });
    expect(renderMarkdown(broken, INPUTS)).toContain(
      'CodeQL did not (wholly) parse these files. The cases in them are still scored, so a silence there may come from the parse error: `x.js`.',
    );
  });

  it('claims that every input was fetched only when nothing is missing', () => {
    expect(markdown).not.toContain('Every pinned input');
    expect(renderMarkdown({ ...report, missing: [] }, INPUTS)).toContain('Every pinned input was fetched and laid out for the tools.');
  });

  it('lists each disagreement under its kind', () => {
    expect(markdown).toContain('- `x` (flaw): noctcore reports, Semgrep silent');
    for (const kind of Object.keys(KINDS)) expect(markdown).toContain(`| ${kind} |`);
  });

  it('asks about every case of the corpus once', () => {
    const corpus = corpusCases(CORPUS);
    expect(new Set(corpus.map((c) => c.id)).size).toBe(corpus.length);
    const cases = loadCorpus(CORPUS, ['security']).categories.flatMap((c) => c.cases);
    expect(corpus).toHaveLength(cases.length);
    expect(corpus.filter((c) => c.flaw)).toHaveLength(cases.filter((c) => c.kind === 'vuln').length);
  });
});
