import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { loadCorpus } from '../src/corpus';
import { loadPlugin } from '../src/score';
import { fixCommitOf, sourceFiles } from '../src/replay/collect';
import { cachePath, fetchSummary, rawUrl } from '../src/replay/fetch';
import { nearTouched, touchedLines } from '../src/replay/locate';
import { isRepo, isSafeRelativePath, ManifestError, parseManifest, readManifest, type ManifestEntry } from '../src/replay/manifest';
import {
  buildReplayBaseline,
  compareReplay,
  gateReplay,
  judgeReplay,
  renderReplayMarkdown,
  summarize,
  UNAVAILABLE_TOLERANCE,
} from '../src/replay/report';
import { categoryForCwe, replayEntry, type ReplayProblem, type ReplayResult } from '../src/replay/score';
import { header, SHELL_CATEGORY, writeCorpus } from './helpers';

const BEFORE = 'a'.repeat(40);
const AFTER = 'b'.repeat(40);

function entry(overrides: Partial<Record<keyof ManifestEntry, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'GHSA-2222-3333-4444',
    package: 'demo',
    repo: 'owner/demo',
    cwe: 'CWE-78',
    vulnerableCommit: BEFORE,
    fixCommit: AFTER,
    files: [{ path: 'lib/run.js' }],
    scope: 'in',
    note: 'lib/run.js interpolates the name into exec.',
    ...overrides,
  };
}

function problemsOf(raw: unknown): readonly string[] {
  try {
    parseManifest(raw);
    return [];
  } catch (error) {
    return (error as ManifestError).problems;
  }
}

describe('manifest validation', () => {
  it('accepts a well-formed entry', () => {
    expect(parseManifest({ entries: [entry()] }).entries).toHaveLength(1);
  });

  it.each([
    ['repo', '../demo'],
    ['repo', 'owner/demo/extra'],
    ['repo', 'owner/..'],
    ['vulnerableCommit', 'abc123'],
    ['fixCommit', 'B'.repeat(40)],
    ['id', 'CVE-2024-0001'],
    ['cwe', 'CWE-89'],
    ['scope', 'maybe'],
    ['note', ''],
  ])('rejects %s = %j', (key, value) => {
    expect(problemsOf({ entries: [entry({ [key]: value })] }).length).toBeGreaterThan(0);
  });

  it.each(['../etc/passwd', '/etc/passwd', 'lib/../../x.js', 'lib\\run.js', 'lib/./run.js', 'lib//run.js', 'README.md', 'lib/run.js?x=1'])(
    'rejects the file path %j',
    (path) => {
      expect(problemsOf({ entries: [entry({ files: [{ path }] })] }).length).toBeGreaterThan(0);
    },
  );

  it('needs a reason for an out-of-scope case, and none for an in-scope one', () => {
    expect(problemsOf({ entries: [entry({ scope: 'out' })] })).toEqual([
      expect.stringContaining('needs "scopeReason"'),
    ]);
    expect(problemsOf({ entries: [entry({ scope: 'out', scopeReason: 'cross-file' })] })).toEqual([]);
    expect(problemsOf({ entries: [entry({ scopeReason: 'cross-file' })] })).toEqual([
      expect.stringContaining('must not carry "scopeReason"'),
    ]);
  });

  it('rejects duplicates and an excluded id that is also an entry', () => {
    expect(problemsOf({ entries: [entry(), entry()] })).toEqual([expect.stringContaining('listed twice')]);
    expect(problemsOf({ entries: [entry()], excluded: [{ id: 'GHSA-2222-3333-4444', reason: 'dup' }] })).toEqual([
      expect.stringContaining('also listed as an entry'),
    ]);
  });

  it('validates the committed manifest: at least 50 advisories across the five CWEs', () => {
    const manifest = readManifest(join(import.meta.dirname, '..', 'advisories', 'manifest.json'));
    expect(manifest.entries.length).toBeGreaterThanOrEqual(50);
    expect(new Set(manifest.entries.map((e) => e.cwe))).toEqual(new Set(['CWE-78', 'CWE-22', 'CWE-918', 'CWE-601', 'CWE-79']));
  });

  it('shapes repos and paths', () => {
    expect(isRepo('sveltejs/kit')).toBe(true);
    expect(isRepo('-bad/kit')).toBe(false);
    expect(isSafeRelativePath('packages/@scope/a+b/src/x.ts')).toBe(true);
    expect(isSafeRelativePath('a/b%2F..%2Fc.js')).toBe(false);
  });
});

describe('fetch', () => {
  it('builds the raw URL only from validated parts, on the raw host', () => {
    const url = rawUrl('owner/demo', BEFORE, 'packages/@scope/x.ts');
    expect(url.href).toBe(`https://raw.githubusercontent.com/owner/demo/${BEFORE}/packages/%40scope/x.ts`);
    expect(() => rawUrl('owner/demo', BEFORE, '../x.js')).toThrow();
    expect(() => rawUrl('evil.com/x/y', BEFORE, 'x.js')).toThrow();
    expect(() => rawUrl('owner/demo', 'main', 'x.js')).toThrow();
  });

  it('keeps cache paths under the root and suffixed', () => {
    const root = join(tmpdir(), 'replay-root');
    expect(cachePath(root, 'GHSA-2222-3333-4444', 'before', 'lib/run.js')).toBe(
      join(root, 'GHSA-2222-3333-4444', 'before', 'lib/run.js.fetched'),
    );
    expect(() => cachePath(root, 'GHSA-2222-3333-4444', 'before', '../run.js')).toThrow();
    expect(() => cachePath(root, '../x', 'before', 'run.js')).toThrow();
  });
});

describe('the fetch summary', () => {
  it('counts the failed files and the advisories they belong to', () => {
    const manifest = parseManifest({
      entries: [entry({ files: [{ path: 'lib/run.js' }, { path: 'lib/other.js' }] }), entry({ id: 'GHSA-3333-4444-5555' })],
    });
    expect(fetchSummary(manifest, [])).toBe('Fetch failures: 0 of 6 file(s), in 0 of 2 advisories.');
    const failure = (path: string): { id: string; side: 'before'; path: string; reason: string } => ({ id: 'GHSA-2222-3333-4444', side: 'before', path, reason: 'HTTP 503' });
    expect(fetchSummary(manifest, [failure('lib/run.js'), failure('lib/other.js')])).toBe('Fetch failures: 2 of 6 file(s), in 1 of 2 advisories.');
  });
});

describe('collect', () => {
  it('takes exactly one linked fix commit', () => {
    const commit = (sha: string): string => `https://github.com/owner/demo/commit/${sha}`;
    expect(fixCommitOf([commit(AFTER), 'https://example.com'])).toEqual({ repo: 'owner/demo', sha: AFTER });
    expect(fixCommitOf([commit(AFTER), commit(BEFORE)])).toBeNull();
    expect(fixCommitOf(['https://github.com/owner/demo/pull/1'])).toBeNull();
  });

  it('keeps modified source files only', () => {
    const files = [
      'lib/run.js',
      'lib/run.test.js',
      'test/run.js',
      'docs/x.js',
      'dist/run.min.js',
      'samples/unit-tests/demo.js',
      'types/index.d.ts',
      'README.md',
    ].map((filename) => ({ filename, status: 'modified' }));
    expect(sourceFiles([...files, { filename: 'lib/new.js', status: 'added' }])).toEqual(['lib/run.js']);
  });
});

describe('locating the fix', () => {
  it('marks changed lines on both sides', () => {
    const touched = touchedLines('a\nb\nc\nd', 'a\nB\nc\nd');
    expect([...touched.before]).toEqual([2]);
    expect([...touched.after]).toEqual([2]);
  });

  it('ties an insertion to the old lines around it', () => {
    const touched = touchedLines('a\nb\nc', 'a\nguard\nb\nc');
    expect([...touched.before].sort()).toEqual([1, 2]);
    expect([...touched.after]).toEqual([2]);
  });

  it('counts a report in the changed function, not in an untouched one', () => {
    const spans = [
      [1, 10],
      [12, 20],
    ] as const;
    const touched = new Set([3]);
    expect(nearTouched(8, spans, touched)).toBe(true);
    expect(nearTouched(15, spans, touched)).toBe(false);
    expect(nearTouched(30, spans, new Set([28]))).toBe(true);
    expect(nearTouched(30, spans, new Set([20]))).toBe(false);
  });
});

/** Writes `files` (`{ 'GHSA-.../before/lib/run.js': '...' }`) as a fetch cache. */
function writeCache(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'noctcore-replay-'));
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, `${path}.fetched`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

async function replay(files: Record<string, string>, raw: Record<string, unknown> = entry()): Promise<ReplayResult> {
  const corpusRoot = writeCorpus({
    'security/demo/category.json': SHELL_CATEGORY,
    'security/demo/x.vuln.js.case': `${header('x')}\nexec(\`ls \${a}\`); // expect: security/no-shell-interpolation\n`,
    'security/demo/x.safe.js.case': `${header('x')}\n// ok\nexecFile('ls', [a]);\n`,
  });
  const categories = loadCorpus(corpusRoot).categories;
  const [parsed] = parseManifest({ entries: [raw] }).entries;
  if (parsed === undefined) throw new Error('no entry');
  const plugin = await loadPlugin('security');
  return replayEntry(parsed, categoryForCwe(categories, 'CWE-78'), plugin, writeCache(files), new Linter({ cwd: corpusRoot }), corpusRoot);
}

const UNRELATED = "function other() {\n  exec(`echo ${process.argv[2]}`);\n}\n";

describe('replaying an advisory', () => {
  it('detects the vulnerable code, stays quiet on the fix, and ignores untouched sinks', async () => {
    const before = `import { exec } from 'node:child_process';\nexport function run(name) {\n  exec(\`ls \${name}\`);\n}\n${UNRELATED}`;
    const after = `import { execFile } from 'node:child_process';\nexport function run(name) {\n  execFile('ls', [name]);\n}\n${UNRELATED}`;
    const result = await replay({
      'GHSA-2222-3333-4444/before/lib/run.js': before,
      'GHSA-2222-3333-4444/after/lib/run.js': after,
    });
    expect(result.rules['security/no-shell-interpolation']).toEqual({ before: 'TP', after: 'TN' });
    expect(result.reports.filter((r) => !r.related)).toHaveLength(2);
  });

  it('charges a report that survives the fix in the changed function', async () => {
    const before = `export function run(name) {\n  exec(\`ls \${name}\`);\n}\n`;
    // A guard in a helper the rule cannot read: the fix is real, the report stays.
    const after = `export function run(name) {\n  assertPlainName(name);\n  exec(\`ls \${name}\`);\n}\n`;
    const result = await replay({
      'GHSA-2222-3333-4444/before/lib/run.js': before,
      'GHSA-2222-3333-4444/after/lib/run.js': after,
    });
    expect(result.rules['security/no-shell-interpolation']).toEqual({ before: 'TP', after: 'FP' });
  });

  it('ignores the fetched code\'s own eslint-disable comments', async () => {
    const before = `/* eslint-disable */\nexport function run(name) {\n  exec(\`ls \${name}\`);\n}\n`;
    const after = `/* eslint-disable */\nexport function run(name) {\n  execFile('ls', [name]);\n}\n`;
    const result = await replay({
      'GHSA-2222-3333-4444/before/lib/run.js': before,
      'GHSA-2222-3333-4444/after/lib/run.js': after,
    });
    expect(result.rules['security/no-shell-interpolation']).toEqual({ before: 'TP', after: 'TN' });
  });

  it('leaves an advisory without an outcome when a file is missing or does not parse', async () => {
    const missing = await replay({ 'GHSA-2222-3333-4444/before/lib/run.js': 'exec(`ls ${a}`);\n' });
    expect(missing.rules['security/no-shell-interpolation']).toEqual({ before: null, after: null });
    expect(missing.problems).toEqual([expect.objectContaining({ side: 'after', kind: 'unavailable' })]);
    const broken = await replay({
      'GHSA-2222-3333-4444/before/lib/run.js': 'exec(`ls ${a}`);\n',
      'GHSA-2222-3333-4444/after/lib/run.js': 'function (\n',
    });
    expect(broken.rules['security/no-shell-interpolation']).toEqual({ before: null, after: null });
    expect(broken.problems).toEqual([expect.objectContaining({ side: 'after', kind: 'unparsed' })]);
  });
});

describe('the replay report and baseline', () => {
  const result = (id: string, before: 'TP' | 'FN' | null, after: 'FP' | 'TN' | null, scope: 'in' | 'out' = 'in'): ReplayResult => ({
    id,
    package: 'demo',
    repo: 'owner/demo',
    cwe: 'CWE-78',
    category: 'security/command-injection',
    scope,
    scopeReason: scope === 'out' ? 'cross-file' : null,
    note: 'a note.',
    files: ['lib/run.js'],
    rules: { 'security/no-shell-interpolation': { before, after } },
    reports: [],
    problems: [],
  });

  it('rates in-scope advisories and counts out-of-scope ones apart', () => {
    const summary = summarize([result('GHSA-a', 'TP', 'TN'), result('GHSA-b', 'FN', 'FP'), result('GHSA-c', 'TP', 'FP', 'out'), result('GHSA-d', null, null)]);
    expect(summary.total).toMatchObject({ tp: 1, fn: 1, fp: 1, tn: 1, detection: 0.5, falseAlarm: 0.5, outOfScope: 1, outOfScopeDetected: 1, unavailable: 1 });
    expect(summary.outOfScope).toEqual({ 'cross-file': 1 });
    expect(renderReplayMarkdown([result('GHSA-a', 'TP', 'TN')], summarize([result('GHSA-a', 'TP', 'TN')]), null, '1.0.0')).toContain('| CWE-78 | 1 | 0 | 0 | 1 | 0 | 0 | 1 | 100% | 0% | +100% | 0 / 0 |');
  });

  it('flags regressions, keeps a side it could not lint, and reports staleness', () => {
    const committed = buildReplayBaseline('p', [result('GHSA-a', 'TP', 'TN'), result('GHSA-b', 'FN', 'TN')], null);
    const now = [result('GHSA-a', 'FN', null), result('GHSA-b', 'TP', 'TN'), result('GHSA-c', 'FN', 'TN')];
    const comparison = compareReplay(committed, now);
    expect(comparison.regressions).toEqual([{ id: 'GHSA-a#security/no-shell-interpolation', side: 'before', from: 'TP', to: 'FN' }]);
    expect(comparison.unavailable).toEqual([{ id: 'GHSA-a#security/no-shell-interpolation', side: 'after', from: 'TN', to: null }]);
    expect(comparison.improvements).toHaveLength(1);
    expect(comparison.added).toEqual(['GHSA-c#security/no-shell-interpolation']);
    expect(comparison.upToDate).toBe(false);
    const updated = buildReplayBaseline('p', now, committed);
    expect(updated.outcomes['GHSA-a#security/no-shell-interpolation']).toEqual({ before: 'FN', after: 'TN' });
    expect(compareReplay(updated, now).upToDate).toBe(true);
  });
});

describe('what a replay run could not tell', () => {
  const RULE = 'security/no-shell-interpolation';
  const CHECK = { check: true, update: false, allowRegressions: false };
  const UPDATE = { check: false, update: true, allowRegressions: false };
  const PLAIN = { check: false, update: false, allowRegressions: false };

  const linted = (id: string, before: 'TP' | 'FN' = 'TP', scope: 'in' | 'out' = 'in'): ReplayResult => ({
    id,
    package: 'demo',
    repo: 'owner/demo',
    cwe: 'CWE-78',
    category: 'security/command-injection',
    scope,
    scopeReason: scope === 'out' ? 'cross-file' : null,
    note: 'a note.',
    files: ['lib/run.js'],
    rules: { [RULE]: { before, after: 'TN' } },
    reports: [],
    problems: [],
  });
  /** The same advisory when one of its files was not fetched, or does not parse: no outcome on either side. */
  const unlinted = (id: string, kind: ReplayProblem['kind'], scope: 'in' | 'out' = 'in'): ReplayResult => ({
    ...linted(id, 'TP', scope),
    rules: { [RULE]: { before: null, after: null } },
    problems: [{ side: 'after', path: 'lib/run.js', kind, detail: kind === 'unparsed' ? '1: Unexpected token' : 'not in the fetch cache' }],
  });
  const ids = ['GHSA-a', 'GHSA-b', 'GHSA-c', 'GHSA-d', 'GHSA-e'];
  const committed = buildReplayBaseline('p', ids.map((id) => linted(id)), null);
  /** A run where the first `count` advisories hit `kind` and the rest lint as recorded. */
  const run = (count: number, kind: ReplayProblem['kind']): ReplayResult[] => ids.map((id, i) => (i < count ? unlinted(id, kind) : linted(id)));
  const judge = (results: readonly ReplayResult[], mode = CHECK): ReturnType<typeof judgeReplay> =>
    judgeReplay(compareReplay(committed, results), gateReplay(results, committed), mode);

  it('passes a run that linted everything', () => {
    expect(gateReplay(run(0, 'unavailable'), committed)).toEqual({ failures: [], tolerated: [] });
    expect(judge(run(0, 'unavailable'))).toMatchObject({ ok: true, problem: false });
  });

  it('tolerates a flaky download: the recorded outcome stands and the advisory is named', () => {
    for (let count = 1; count <= UNAVAILABLE_TOLERANCE; count++) {
      const results = run(count, 'unavailable');
      const gate = gateReplay(results, committed);
      expect(gate.failures).toEqual([]);
      expect(gate.tolerated).toEqual(ids.slice(0, count));
      const verdict = judge(results);
      expect(verdict).toMatchObject({ ok: true, problem: false });
      expect(verdict.lines.join('\n')).toContain('GHSA-a');
      // The recorded TP is kept, not erased, when the baseline is written.
      expect(buildReplayBaseline('p', results, committed).outcomes[`GHSA-a#${RULE}`]).toEqual({ before: 'TP', after: 'TN' });
    }
  });

  it('fails the check when more advisories than the tolerance could not be fetched', () => {
    const results = run(UNAVAILABLE_TOLERANCE + 1, 'unavailable');
    const gate = gateReplay(results, committed);
    expect(gate.failures).toEqual([expect.stringContaining(`${UNAVAILABLE_TOLERANCE + 1} advisories could not be fetched`)]);
    expect(gate.tolerated).toEqual([]);
    expect(judge(results)).toMatchObject({ ok: false, write: false, problem: true });
    // A full outage: nothing was linted, and the comparison alone sees no regression in it.
    const outage = run(ids.length, 'unavailable');
    expect(compareReplay(committed, outage).regressions).toEqual([]);
    expect(judge(outage)).toMatchObject({ ok: false, problem: true });
  });

  it('counts out-of-scope advisories too: the ratchet holds their outcomes as well', () => {
    const results = ids.map((id, i) => (i < UNAVAILABLE_TOLERANCE + 1 ? unlinted(id, 'unavailable', 'out') : linted(id)));
    expect(judge(results).ok).toBe(false);
  });

  it('fails the check on a single parse error, in or out of scope', () => {
    for (const scope of ['in', 'out'] as const) {
      const results = [unlinted('GHSA-a', 'unparsed', scope), ...ids.slice(1).map((id) => linted(id))];
      const gate = gateReplay(results, committed);
      expect(gate.failures).toEqual(['GHSA-a after lib/run.js does not parse (1: Unexpected token)']);
      expect(gate.tolerated).toEqual([]);
      const verdict = judge(results);
      expect(verdict).toMatchObject({ ok: false, write: false, problem: true });
      expect(verdict.lines.join('\n')).toContain('does not parse');
    }
  });

  it('fails the check on an unfetched advisory that has no recorded outcome to keep', () => {
    // GHSA-new was added to the manifest and recorded while its download failed: null in the baseline.
    const first = [...ids.map((id) => linted(id)), unlinted('GHSA-new', 'unavailable')];
    const recorded = buildReplayBaseline('p', first, committed);
    expect(recorded.outcomes[`GHSA-new#${RULE}`]).toEqual({ before: null, after: null });
    const gate = gateReplay(first, recorded);
    expect(gate.failures).toEqual(['GHSA-new could not be fetched and the baseline records no outcome to keep for it']);
    expect(judgeReplay(compareReplay(recorded, first), gate, CHECK).ok).toBe(false);
    // With no baseline at all, nothing unfetched can be vouched for.
    expect(gateReplay(run(1, 'unavailable'), null).failures).toHaveLength(1);
  });

  it('puts a regression first, and never lets an unlinted advisory hide one', () => {
    const results = [linted('GHSA-a', 'FN'), unlinted('GHSA-b', 'unparsed'), ...ids.slice(2).map((id) => linted(id))];
    const verdict = judge(results);
    expect(verdict.ok).toBe(false);
    expect(verdict.lines[0]).toContain('1 outcome(s) got worse');
  });

  it('refuses to update from a run that could not tell, unless told to record it', () => {
    for (const results of [run(1, 'unparsed'), run(UNAVAILABLE_TOLERANCE + 1, 'unavailable')]) {
      const refused = judge(results, UPDATE);
      expect(refused).toMatchObject({ ok: false, write: false, problem: true });
      expect(refused.lines[0]).toContain('Refusing to update');
      expect(judge(results, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true, problem: true });
    }
    // A flaky download does not block an update.
    expect(judge(run(1, 'unavailable'), UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
  });

  it('reports the same problems without --check, and exits 0', () => {
    const verdict = judge(run(1, 'unparsed'), PLAIN);
    expect(verdict).toMatchObject({ ok: true, write: false, problem: true });
    expect(verdict.lines.join('\n')).toContain('does not parse');
  });

  it('lists what it could not tell in the report', () => {
    const results = [unlinted('GHSA-a', 'unparsed'), unlinted('GHSA-b', 'unavailable'), ...ids.slice(2).map((id) => linted(id))];
    const markdown = renderReplayMarkdown(results, summarize(results), compareReplay(committed, results), '1.0.0', gateReplay(results, committed));
    expect(markdown).toContain('## What this run could not tell (1)');
    expect(markdown).toContain('- GHSA-a after lib/run.js does not parse (1: Unexpected token)');
    expect(markdown).toContain(`recorded outcomes kept (at most ${UNAVAILABLE_TOLERANCE} are tolerated): GHSA-b.`);
  });
});
