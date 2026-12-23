import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';

import { Linter, type Rule } from 'eslint';
import { describe, expect, it } from 'vitest';

import { loadCorpus } from '../src/corpus';
import { categoryConfig, eslintRuleId, loadPlugin, type LoadedPlugin } from '../src/score';
import { fixCommitOf, sourceFiles } from '../src/replay/collect';
import { bindMount, CONTAINER_CLI, CONTAINER_OUT, CONTAINER_REPO, CONTAINER_SOURCES, lintContainerArgs } from '../src/replay/container';
import { cachePath, fetchManifest, fetchOne, fetchSummary, rawUrl, readCapped, type Fetcher } from '../src/replay/fetch';
import { functionSpans, nearTouched, touchedLines } from '../src/replay/locate';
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
import { categoryForCwe, replayEntry, replayManifest, type ReplayProblem, type ReplayResult } from '../src/replay/score';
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

  const SHELL = 'security/no-shell-interpolation';

  it('accepts rule options on an in-scope entry and keeps them', () => {
    const options = { [SHELL]: { x: 1 } };
    expect(parseManifest({ entries: [entry({ options })] }).entries[0]?.options).toEqual(options);
    expect(parseManifest({ entries: [entry()] }).entries[0]).not.toHaveProperty('options');
  });

  it.each([
    ['nothing', {}],
    ['an array', [{ x: 1 }]],
    ['a string', 'x'],
    ['an empty value', { [SHELL]: {} }],
    ['a string value', { [SHELL]: 'x' }],
    ['an array value', { [SHELL]: ['x'] }],
    ['a key without its plugin', { 'no-shell-interpolation': { x: 1 } }],
  ])('rejects options that are %s', (_, options) => {
    expect(problemsOf({ entries: [entry({ options })] })).toEqual([expect.stringContaining('"options')]);
  });

  it('rejects options for a rule the entry does not list, and on an out-of-scope case', () => {
    const options = { [SHELL]: { x: 1 } };
    expect(problemsOf({ entries: [entry({ options, rules: [SHELL] })] })).toEqual([]);
    expect(problemsOf({ entries: [entry({ options, rules: ['security/no-shell-args'] })] })).toEqual([
      expect.stringContaining('not in "rules"'),
    ]);
    expect(problemsOf({ entries: [entry({ options, scope: 'out', scopeReason: 'cross-file' })] })).toEqual([
      expect.stringContaining('must not carry "options"'),
    ]);
  });

  // The replay runs at night, so an option the rule's schema refuses has to fail here.
  it('names options the committed rules accept', async () => {
    const root = join(import.meta.dirname, '..');
    const categories = loadCorpus(join(root, 'corpus'), ['security']).categories;
    const plugin = await loadPlugin('security');
    const linter = new Linter();
    const configured = readManifest(join(root, 'advisories', 'manifest.json')).entries.filter((e) => e.options !== undefined);
    expect(configured.length).toBeGreaterThan(0);
    for (const e of configured) {
      const category = categoryForCwe(categories, e.cwe);
      const lint = (rule: string, options: Record<string, unknown>): unknown =>
        linter.verify('', [...categoryConfig(category, plugin), { rules: { [eslintRuleId(rule)]: ['error', options] } }], {
          filename: 'a.js',
        });
      for (const [rule, options] of Object.entries(e.options ?? {})) {
        expect(category.config.rules).toContain(rule);
        expect(lint(rule, options)).toEqual([]);
        expect(() => lint(rule, { requestObject: ['x'] })).toThrow();
      }
    }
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

describe('fetching one file', () => {
  const [parsed] = parseManifest({ entries: [entry()] }).entries;
  const demo = parsed as ManifestEntry;
  const freshRoot = (): string => mkdtempSync(join(tmpdir(), 'noctcore-replay-fetch-'));
  const cached = (root: string): string => cachePath(root, demo.id, 'before', 'lib/run.js');
  /** A body of `chunks` chunks of `size` bytes with no content-length, counting what was pulled and whether it was cancelled. */
  const streamed = (chunks: number, size: number): { response: Response; pulled: () => number; cancelled: () => boolean } => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled === chunks) controller.close();
          else controller.enqueue(new Uint8Array(size).fill(97 + (pulled++ % 26)));
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { response: new Response(body), pulled: () => pulled, cancelled: () => cancelled };
  };

  it('asks for the pinned URL and refuses redirects instead of following them', async () => {
    const calls: { url: string; redirect: RequestInit['redirect'] }[] = [];
    const fetcher: Fetcher = (url, init) => {
      calls.push({ url: url.href, redirect: init.redirect });
      return Promise.resolve(new Response('exec(a);\n'));
    };
    const root = freshRoot();
    expect(await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher })).toBeNull();
    expect(calls).toEqual([{ url: `https://raw.githubusercontent.com/owner/demo/${BEFORE}/lib/run.js`, redirect: 'error' }]);
    expect(readFileSync(cached(root), 'utf8')).toBe('exec(a);\n');
  });

  it('records a refused redirect as a failure and caches nothing', async () => {
    // What fetch does with `redirect: 'error'` when the server answers 3xx.
    const refusing: Fetcher = () => Promise.reject(new TypeError('fetch failed: unexpected redirect'));
    const root = freshRoot();
    expect(await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher: refusing })).toEqual({
      id: demo.id,
      side: 'before',
      path: 'lib/run.js',
      reason: 'fetch failed: unexpected redirect',
    });
    expect(existsSync(cached(root))).toBe(false);
  });

  it('refuses a response that was redirected anyway, or that came from another host', async () => {
    const from = (props: Record<string, unknown>): Fetcher => () => {
      const response = new Response('exec(a);\n');
      for (const [key, value] of Object.entries(props)) Object.defineProperty(response, key, { value });
      return Promise.resolve(response);
    };
    for (const props of [{ redirected: true, url: 'https://raw.githubusercontent.com/owner/other/x.js' }, { url: 'https://example.com/x.js' }]) {
      const root = freshRoot();
      expect(await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher: from(props) })).toMatchObject({ reason: 'redirected off raw.githubusercontent.com' });
      expect(existsSync(cached(root))).toBe(false);
    }
  });

  it('stops reading a body with no content-length at the cap', async () => {
    const endless = streamed(Number.POSITIVE_INFINITY, 4);
    const root = freshRoot();
    expect(await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher: () => Promise.resolve(endless.response), maxBytes: 10 })).toMatchObject({
      reason: 'larger than 10 bytes',
    });
    // 12 bytes cross the cap: three chunks are read, the download is cancelled, nothing is cached.
    expect(endless.pulled()).toBe(3);
    expect(endless.cancelled()).toBe(true);
    expect(existsSync(cached(root))).toBe(false);
  });

  it('keeps a streamed body that fits, to the byte', async () => {
    const exact = streamed(2, 5);
    expect((await readCapped(exact.response, 10))?.byteLength).toBe(10);
    expect(await readCapped(streamed(3, 5).response, 10)).toBeNull();
    expect((await readCapped(new Response(null), 10))?.byteLength).toBe(0);
    const root = freshRoot();
    expect(await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher: () => Promise.resolve(streamed(2, 5).response), maxBytes: 10 })).toBeNull();
    expect(readFileSync(cached(root), 'utf8')).toBe('aaaaabbbbb');
  });

  it('refuses a declared length over the cap without reading the body', async () => {
    const big = streamed(1, 4);
    const fetcher: Fetcher = () => {
      const response = new Response(big.response.body, { headers: { 'content-length': '11' } });
      return Promise.resolve(response);
    };
    expect(await fetchOne(demo, 'before', 'lib/run.js', freshRoot(), { fetcher, maxBytes: 10 })).toMatchObject({ reason: 'larger than 10 bytes' });
    expect(big.pulled()).toBe(0);
  });

  it('reports a failed status and a network error per file, and fetches the rest', async () => {
    const manifest = parseManifest({ entries: [entry({ files: [{ path: 'lib/run.js' }, { path: 'lib/gone.js' }, { path: 'lib/down.js' }] })] });
    const fetcher: Fetcher = (url) => {
      if (url.pathname.endsWith('/lib/gone.js')) return Promise.resolve(new Response('', { status: 404 }));
      if (url.pathname.endsWith('/lib/down.js')) return Promise.reject(new Error('connect ETIMEDOUT'));
      return Promise.resolve(new Response('ok'));
    };
    const root = freshRoot();
    const failures = await fetchManifest(manifest, root, { fetcher, wait: () => Promise.resolve() });
    expect(failures.map((f) => `${f.side} ${f.path}: ${f.reason}`).sort()).toEqual([
      'after lib/down.js: connect ETIMEDOUT (after 3 tries)',
      'after lib/gone.js: HTTP 404',
      'before lib/down.js: connect ETIMEDOUT (after 3 tries)',
      'before lib/gone.js: HTTP 404',
    ]);
    expect(existsSync(cached(root))).toBe(true);
  });
});

describe('retrying a download', () => {
  const [parsed] = parseManifest({ entries: [entry()] }).entries;
  const demo = parsed as ManifestEntry;
  type Step = number | Error | 'ok';
  /** Fetches with a scripted fetcher: each step is a status, a rejection or a good body; the last step repeats. */
  const fetchWith = async (steps: readonly Step[], extra: { attempts?: number; maxBytes?: number } = {}): Promise<{ failure: Awaited<ReturnType<typeof fetchOne>>; calls: number; waits: number[]; cached: boolean }> => {
    const root = mkdtempSync(join(tmpdir(), 'noctcore-replay-retry-'));
    const waits: number[] = [];
    let calls = 0;
    const fetcher: Fetcher = () => {
      const step = steps[Math.min(calls++, steps.length - 1)] as Step;
      if (step instanceof Error) return Promise.reject(step);
      return Promise.resolve(step === 'ok' ? new Response('exec(a);\n') : new Response('', { status: step }));
    };
    const wait = (ms: number): Promise<void> => {
      waits.push(ms);
      return Promise.resolve();
    };
    const failure = await fetchOne(demo, 'before', 'lib/run.js', root, { fetcher, wait, ...extra });
    return { failure, calls, waits, cached: existsSync(cachePath(root, demo.id, 'before', 'lib/run.js')) };
  };
  const bunRedirect = Object.assign(new TypeError('UnexpectedRedirect fetching "https://raw.githubusercontent.com/x"'), { code: 'UnexpectedRedirect' });
  const nodeRedirect = new TypeError('fetch failed', { cause: new Error('unexpected redirect') });

  it.each<[string, Step[]]>([
    ['a 503', [503, 'ok']],
    ['a 500 then a 502', [500, 502, 'ok']],
    ['a rate limit', [429, 'ok']],
    ['a network error', [new TypeError('fetch failed', { cause: new Error('ECONNRESET') }), 'ok']],
    ['a timeout', [new DOMException('The operation timed out.', 'TimeoutError'), 'ok']],
  ])('fetches the file after %s', async (_name, steps) => {
    const result = await fetchWith(steps);
    expect(result.failure).toBeNull();
    expect(result.cached).toBe(true);
    expect(result.calls).toBe(steps.length);
    // A doubling wait before each further try.
    expect(result.waits).toEqual([500, 1000].slice(0, steps.length - 1));
  });

  it.each<[string, Step, string]>([
    ['a 503 that stays', 503, 'HTTP 503 (after 3 tries)'],
    ['a rate limit that stays', 429, 'HTTP 429 (after 3 tries)'],
    ['a network error that stays', new Error('connect ETIMEDOUT'), 'connect ETIMEDOUT (after 3 tries)'],
  ])('gives up on %s: a failure, nothing cached', async (_name, step, reason) => {
    const result = await fetchWith([step]);
    expect(result.failure).toEqual({ id: demo.id, side: 'before', path: 'lib/run.js', reason });
    expect(result.cached).toBe(false);
    expect(result.calls).toBe(3);
    expect(result.waits).toEqual([500, 1000]);
  });

  it.each<[string, Step]>([
    ['a 404', 404],
    ['a 403', 403],
    ['a 400', 400],
    ['a redirect refused by Bun', bunRedirect],
    ['a redirect refused by Node', nodeRedirect],
  ])('does not try again after %s, even when the next try would succeed', async (_name, step) => {
    const result = await fetchWith([step, 'ok']);
    expect(result.failure).not.toBeNull();
    expect(result.failure?.reason).not.toContain('tries');
    expect(result).toMatchObject({ calls: 1, waits: [], cached: false });
  });

  it('does not try again after a body over the size cap', async () => {
    const result = await fetchWith(['ok'], { maxBytes: 3 });
    expect(result.failure?.reason).toBe('larger than 3 bytes');
    expect(result).toMatchObject({ calls: 1, waits: [], cached: false });
  });

  it('stops at the number of tries it is given', async () => {
    expect(await fetchWith([503, 'ok'], { attempts: 1 })).toMatchObject({ calls: 1, waits: [], cached: false, failure: { reason: 'HTTP 503' } });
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
      { start: { line: 1, column: 0 }, end: { line: 10, column: 1 } },
      { start: { line: 12, column: 0 }, end: { line: 20, column: 1 } },
    ];
    const touched = new Set([3]);
    expect(nearTouched({ line: 8, column: 0 }, spans, touched)).toBe(true);
    expect(nearTouched({ line: 15, column: 0 }, spans, touched)).toBe(false);
    expect(nearTouched({ line: 30, column: 0 }, spans, new Set([28]))).toBe(true);
    expect(nearTouched({ line: 30, column: 0 }, spans, new Set([20]))).toBe(false);
  });

  // A callback passed to the sink starts on the sink's own line, so the line alone cannot tell the two apart.
  const CALLBACK_ON_SINK_LINE = [
    'const writeJson = (file, content) => {',
    '  let out = dir',
    '  out += `/${file}.json`',
    '  fs.writeFileSync(out, content, (error) => {',
    '    if (error) throw error',
    '  })',
    '}',
  ].join('\n');

  it('gives a sink on the line its callback starts on to the outer function', () => {
    const spans = functionSpans(CALLBACK_ON_SINK_LINE, 'a.js');
    const column = '  fs.writeFileSync('.length;
    expect(nearTouched({ line: 4, column }, spans, new Set([3]))).toBe(true);
  });

  it('keeps a report inside that callback in the callback', () => {
    const spans = functionSpans(CALLBACK_ON_SINK_LINE, 'a.js');
    expect(nearTouched({ line: 5, column: 4 }, spans, new Set([3]))).toBe(false);
  });

  it('keeps a one-line callback and a module-level report as they are', () => {
    const source = "import fs from 'fs';\nconst root = '/srv';\nconst names = list(root);\nnames.forEach((n) => fs.unlinkSync(n));\n";
    const spans = functionSpans(source, 'a.js');
    const n = 'names.forEach((n) => fs.unlinkSync('.length;
    expect(nearTouched({ line: 4, column: n }, spans, new Set([2]))).toBe(false);
    expect(nearTouched({ line: 3, column: 0 }, spans, new Set([1]))).toBe(true);
    expect(nearTouched({ line: 12, column: 0 }, spans, new Set([2]))).toBe(false);
  });

  it('takes the start of a function as inside it and the end as outside', () => {
    const spans = [{ start: { line: 2, column: 4 }, end: { line: 2, column: 12 } }];
    const far = new Set([20]);
    expect(nearTouched({ line: 2, column: 4 }, spans, new Set([2]))).toBe(true);
    // Outside the function, the module-level radius applies.
    expect(nearTouched({ line: 2, column: 12 }, spans, new Set([4]))).toBe(true);
    expect(nearTouched({ line: 2, column: 4 }, spans, new Set([4]))).toBe(false);
    expect(nearTouched({ line: 2, column: 4 }, spans, far)).toBe(false);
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

  // ESLint counts columns from 1 and the AST from 0: one column off, a report on the last character of a
  // function falls outside it. The rule here reports a one-character name, so that character is the report.
  it('places a report by the column the AST gives it, not the one ESLint prints', () => {
    const source = (first: string): string => `export const run = (a, p) =>\n  ${first} +\n  a +\n  a +\n  a +\n  a +\n  p;\n`;
    const real = { meta: {}, create: (context: Rule.RuleContext): Rule.RuleListener => ({ 'BinaryExpression > Identifier[name="p"]': (node: Rule.Node) => context.report({ node, message: 'p' }) }) };
    const rules = { 'noctcore-security/no-shell-interpolation': 'error' };
    const plugin: LoadedPlugin = {
      short: 'security',
      packageName: '@noctcore/eslint-plugin-security',
      namespace: 'noctcore-security',
      plugin: {
        rules: { 'no-shell-interpolation': real },
        configs: { recommended: { plugins: { 'noctcore-security': { rules: { 'no-shell-interpolation': real } } }, rules } },
      },
      recommended: new Set(['no-shell-interpolation']),
    };
    const corpusRoot = writeCorpus({ 'security/demo/category.json': SHELL_CATEGORY });
    const [parsed] = parseManifest({ entries: [entry()] }).entries as [ManifestEntry];
    const files = { [`${parsed.id}/before/lib/run.js`]: source('a.old'), [`${parsed.id}/after/lib/run.js`]: source('a.new') };
    const category = categoryForCwe(loadCorpus(corpusRoot).categories, 'CWE-78');
    const result = replayEntry(parsed, category, plugin, writeCache(files), new Linter({ cwd: corpusRoot }), corpusRoot);
    expect(result.reports).toEqual([
      expect.objectContaining({ side: 'before', line: 7, related: true }),
      expect.objectContaining({ side: 'after', line: 7, related: true }),
    ]);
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

describe('replaying an advisory with configured options', () => {
  const PATH = 'security/require-path-containment';
  const ID = 'GHSA-2222-3333-4444';
  const OPTIONS = { [PATH]: { requestObjects: ['doc'], sanitizers: ['resolveSafeChildPath'] } };
  const deletes = (path: string): string =>
    `import fs from 'node:fs';\nexport const del = async ({ dir, doc }) => {\n  await fs.promises.unlink(${path});\n};`;
  const BEFORE_SOURCE = deletes('`${dir}/${doc.filename}`');
  const FILES = {
    [`${ID}/before/lib/del.js`]: BEFORE_SOURCE,
    [`${ID}/after/lib/del.js`]: deletes('resolveSafeChildPath(dir, doc.filename)'),
  };
  const traversal = (overrides: Partial<Record<keyof ManifestEntry, unknown>> = {}): ManifestEntry =>
    parseManifest({ entries: [entry({ cwe: 'CWE-22', files: [{ path: 'lib/del.js' }], ...overrides })] }).entries[0] as ManifestEntry;
  const run = async (e: ManifestEntry, files: Record<string, string> = FILES): Promise<ReplayResult> => {
    const corpus = loadCorpus(join(import.meta.dirname, '..', 'corpus'), ['security']);
    const plugin = await loadPlugin('security');
    const cwd = mkdtempSync(join(tmpdir(), 'noctcore-replay-cwd-'));
    return replayManifest([e], corpus.categories, plugin, writeCache(files), cwd)[0] as ReplayResult;
  };

  it('records what naming the source detects, apart from the default outcome', async () => {
    const plain = await run(traversal());
    const result = await run(traversal({ options: OPTIONS }));
    expect(plain).not.toHaveProperty('configured');
    expect(plain).not.toHaveProperty('configuredReports');
    expect(result.rules[PATH]).toEqual({ before: 'FN', after: 'TN' });
    expect(result.configured).toEqual({ [PATH]: { options: OPTIONS[PATH], before: 'TP', after: 'TN' } });
    expect(result.rules).toEqual(plain.rules);
    expect(result.reports).toEqual(plain.reports);
    expect(result.configuredReports).toEqual([
      expect.objectContaining({ rule: PATH, side: 'before', line: 3, related: true, message: expect.stringContaining('doc.filename') }),
    ]);
  });

  it('holds a configured report to the line ranges too', async () => {
    const result = await run(traversal({ options: OPTIONS, files: [{ path: 'lib/del.js', lines: [[1, 1]] }] }));
    expect(result.configured?.[PATH]).toMatchObject({ before: 'FN', after: 'TN' });
    expect(result.configuredReports).toEqual([expect.objectContaining({ side: 'before', related: false })]);
  });

  it('ties a configured sink to its function when the callback it takes starts on its line', async () => {
    const source = (name: string): string =>
      `import fs from 'node:fs';\nconst writeJson = (file, content) => {\n  const out = ${name};\n  fs.writeFileSync(\`data/\${out}\`, content, (error) => {\n    if (error) throw error;\n  });\n};`;
    const result = await run(traversal({ options: { [PATH]: { requestObjects: ['file'] } } }), {
      [`${ID}/before/lib/del.js`]: source('file.name'),
      [`${ID}/after/lib/del.js`]: source('file.name.trim()'),
    });
    expect(result.configured?.[PATH]).toMatchObject({ before: 'TP', after: 'FP' });
  });

  it.each([
    ['is missing', undefined, 'unavailable'],
    ['does not parse', 'function (\n', 'unparsed'],
  ])('leaves the configured outcome empty too, with one problem, when a file %s', async (_, after, kind) => {
    const files: Record<string, string> = { [`${ID}/before/lib/del.js`]: BEFORE_SOURCE };
    if (after !== undefined) files[`${ID}/after/lib/del.js`] = after;
    const result = await run(traversal({ options: OPTIONS }), files);
    expect(result.configured?.[PATH]).toEqual({ options: OPTIONS[PATH], before: null, after: null });
    expect(result.problems).toEqual([expect.objectContaining({ side: 'after', kind })]);
  });

  it('refuses options for a rule that does not measure the advisory', async () => {
    const e = traversal({ options: { 'security/no-shell-interpolation': { x: 1 } } });
    await expect(run(e)).rejects.toThrow('security/no-shell-interpolation not measured');
  });
});

describe('configured outcomes in the baseline', () => {
  const PATH = 'security/require-path-containment';
  const ID = `GHSA-a#${PATH}`;
  const UPDATE = { check: false, update: true, allowRegressions: false };
  const CHECK = { check: true, update: false, allowRegressions: false };
  const NO_GATE = { failures: [], tolerated: [] };
  const DOC = { requestObjects: ['doc'], sanitizers: ['a', 'b'] };
  type Before = 'TP' | 'FN' | null;
  type After = 'FP' | 'TN' | null;

  const advisory = (configured?: { options?: Record<string, unknown>; before?: Before; after?: After }): ReplayResult => ({
    id: 'GHSA-a',
    package: 'demo',
    repo: 'owner/demo',
    cwe: 'CWE-22',
    category: 'security/path-traversal',
    scope: 'in',
    scopeReason: null,
    note: 'a note.',
    files: ['lib/del.js'],
    rules: { [PATH]: { before: 'FN', after: 'TN' } },
    reports: [],
    problems: [],
    ...(configured === undefined
      ? {}
      : {
          configured: {
            [PATH]: { options: DOC, before: 'TP' as Before, after: 'TN' as After, ...configured },
          },
        }),
  });
  const recorded = [advisory({})];
  const committed = buildReplayBaseline('p', recorded, null);
  const judge = (results: readonly ReplayResult[], mode: typeof UPDATE): ReturnType<typeof judgeReplay> =>
    judgeReplay(compareReplay(committed, results), NO_GATE, mode);

  it('records them beside the outcomes, and leaves the map out when there are none', () => {
    expect(committed.configured).toEqual({ [ID]: { options: DOC, before: 'TP', after: 'TN' } });
    expect(committed.outcomes).toEqual({ [ID]: { before: 'FN', after: 'TN' } });
    expect(buildReplayBaseline('p', [advisory()], null)).not.toHaveProperty('configured');
    expect(compareReplay(committed, recorded)).toMatchObject({ optionChanges: [], upToDate: true });
  });

  it.each([
    ['TP to FN', { before: 'FN' as const }, 'before TP -> FN'],
    ['TN to FP', { after: 'FP' as const }, 'after TN -> FP'],
  ])('counts a configured %s as a regression', (_, change, line) => {
    const now = [advisory(change)];
    expect(compareReplay(committed, now).regressions).toEqual([expect.objectContaining({ id: `${ID} (configured)` })]);
    const checked = judge(now, CHECK);
    expect(checked.ok).toBe(false);
    expect(checked.lines.join('\n')).toContain(`${ID} (configured) ${line.replace(' ', ': ')}`);
    expect(judge(now, UPDATE)).toMatchObject({ ok: false, write: false });
  });

  it('does not compare outcomes recorded under other options, and refuses to record them unasked', () => {
    const now = [advisory({ options: { requestObjects: ['row'] }, before: 'FN' })];
    const comparison = compareReplay(committed, now);
    expect(comparison.regressions).toEqual([]);
    expect(comparison.improvements).toEqual([]);
    expect(comparison.optionChanges).toEqual([
      { id: `${ID} (configured)`, from: DOC, to: { requestObjects: ['row'] }, before: 'TP', after: 'TN' },
    ]);
    expect(comparison.upToDate).toBe(false);
    expect(judge(now, CHECK).ok).toBe(false);
    expect(judge(now, UPDATE)).toMatchObject({ ok: false, write: false });
    expect(judge(now, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true });
  });

  it('reads options in another key order as the same, and another array order as other', () => {
    const reordered = [advisory({ options: { sanitizers: ['a', 'b'], requestObjects: ['doc'] } })];
    expect(compareReplay(committed, reordered)).toMatchObject({ optionChanges: [], upToDate: true });
    const swapped = [advisory({ options: { requestObjects: ['doc'], sanitizers: ['b', 'a'] } })];
    expect(compareReplay(committed, swapped).optionChanges).toHaveLength(1);
  });

  it('records a changed option of a never-linted outcome without being asked', () => {
    const never = buildReplayBaseline('p', [advisory({ before: null, after: null })], null);
    const comparison = compareReplay(never, [advisory({ options: { requestObjects: ['row'] } })]);
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
    expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
  });

  it('treats dropped options as a removed outcome', () => {
    const dropped = [advisory()];
    const comparison = compareReplay(committed, dropped);
    expect(comparison.removed).toEqual([`${ID} (configured)`]);
    expect(comparison.removedOutcomes).toEqual([{ id: `${ID} (configured)`, before: 'TP', after: 'TN' }]);
    expect(judge(dropped, UPDATE)).toMatchObject({ ok: false, write: false });
    expect(judge(dropped, CHECK).ok).toBe(false);
  });

  it('reports a new configured outcome as added', () => {
    const before = buildReplayBaseline('p', [advisory()], null);
    const comparison = compareReplay(before, recorded);
    expect(comparison.added).toEqual([`${ID} (configured)`]);
    expect(comparison.upToDate).toBe(false);
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
  });

  const unfetched = (options: Record<string, unknown>): ReplayResult => ({
    ...advisory({ options, before: null, after: null }),
    rules: { [PATH]: { before: null, after: null } },
    problems: [{ side: 'after', path: 'lib/del.js', kind: 'unavailable', detail: 'x' }],
  });

  it('lets a recorded configured outcome vouch for an unfetched advisory only under the same options', () => {
    const same = [unfetched(DOC)];
    expect(gateReplay(same, committed)).toEqual({ failures: [], tolerated: ['GHSA-a'] });
    expect(buildReplayBaseline('p', same, committed).configured?.[ID]).toEqual({ options: DOC, before: 'TP', after: 'TN' });
    expect(compareReplay(committed, same).unavailable.map((c) => c.id)).toContain(`${ID} (configured)`);
    const other = [unfetched({ requestObjects: ['row'] })];
    expect(gateReplay(other, committed).failures).toEqual([expect.stringContaining('GHSA-a could not be fetched')]);
    expect(buildReplayBaseline('p', other, committed).configured?.[ID]).toMatchObject({ before: null, after: null });
  });

  it('keeps them out of the rates and lists them with their reports', () => {
    const message = 'Path built from `doc.filename` reaches unlink.';
    const result: ReplayResult = {
      ...advisory({}),
      configuredReports: [
        { rule: PATH, side: 'before', path: 'lib/del.js', line: 3, message, related: true },
        { rule: PATH, side: 'before', path: 'lib/del.js', line: 9, message: 'far from the fix', related: false },
      ],
    };
    expect(summarize([result])).toEqual(summarize([advisory()]));
    const markdown = renderReplayMarkdown([result], summarize([result]), compareReplay(committed, [result]), '1.0.0');
    const section = markdown.slice(markdown.indexOf('## Detected when the source is named (not in the rates)'));
    expect(section).toContain('{"requestObjects":["doc"],"sanitizers":["a","b"]}');
    expect(section).toContain('by default: FN before, TN after; configured: TP before, TN after');
    expect(section).toContain(`before owner/demo/lib/del.js:3: ${message}`);
    expect(section).not.toContain('far from the fix');
    const changed = [advisory({ options: { requestObjects: ['row'] } })];
    expect(renderReplayMarkdown(changed, summarize(changed), compareReplay(committed, changed), '1.0.0')).toContain(
      `\`${ID} (configured)\`: {"requestObjects":["doc"],"sanitizers":["a","b"]} -> {"requestObjects":["row"]}`,
    );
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

describe('manifest edits and the replay ratchet', () => {
  const SHELL = 'security/no-shell-interpolation';
  const ARGS = 'security/no-shell-args';
  const UPDATE = { check: false, update: true, allowRegressions: false };
  const CHECK = { check: true, update: false, allowRegressions: false };
  const NO_GATE = { failures: [], tolerated: [] };
  type Rules = ReplayResult['rules'];

  const advisory = (id: string, rules: Rules, scope: 'in' | 'out' = 'in'): ReplayResult => ({
    id,
    package: 'demo',
    repo: 'owner/demo',
    cwe: 'CWE-78',
    category: 'security/command-injection',
    scope,
    scopeReason: scope === 'out' ? 'cross-file' : null,
    note: 'a note.',
    files: ['lib/run.js'],
    rules,
    reports: [],
    problems: [],
  });
  const caught: Rules = { [SHELL]: { before: 'TP', after: 'TN' } };
  const wrong: Rules = { [SHELL]: { before: 'FN', after: 'FP' } };
  const recorded = [advisory('GHSA-a', caught), advisory('GHSA-b', wrong), advisory('GHSA-c', { ...caught, [ARGS]: { before: 'FN', after: 'TN' } })];
  const committed = buildReplayBaseline('p', recorded, null);
  const judge = (results: readonly ReplayResult[], mode: typeof UPDATE): ReturnType<typeof judgeReplay> =>
    judgeReplay(compareReplay(committed, results), NO_GATE, mode);

  it('records the scope of every advisory beside its outcomes', () => {
    expect(committed.scopes).toEqual({ 'GHSA-a': 'in', 'GHSA-b': 'in', 'GHSA-c': 'in' });
    expect(compareReplay(committed, recorded)).toMatchObject({ removedOutcomes: [], scopeChanges: [], upToDate: true });
  });

  it('refuses to update when an advisory with a detection is dropped, unless told to', () => {
    const dropped = recorded.filter((r) => r.id !== 'GHSA-a');
    const comparison = compareReplay(committed, dropped);
    expect(comparison.regressions).toEqual([]);
    expect(comparison.removedOutcomes).toEqual([{ id: `GHSA-a#${SHELL}`, before: 'TP', after: 'TN' }]);
    const refused = judge(dropped, UPDATE);
    expect(refused).toMatchObject({ ok: false, write: false, problem: true });
    expect(refused.lines.join('\n')).toContain(`removed GHSA-a#${SHELL}: was TP before, TN after`);
    expect(judge(dropped, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true, problem: true });
    const checked = judge(dropped, CHECK);
    expect(checked.ok).toBe(false);
    expect(checked.lines[0]).toContain('takes 1 recorded outcome(s) out of the ratchet');
  });

  it('refuses to update when an entry\'s rules are narrowed away from a recorded outcome', () => {
    // GHSA-c kept only the rule that misses: the TP of the other rule leaves the baseline.
    const narrowed = recorded.map((r) => (r.id === 'GHSA-c' ? advisory('GHSA-c', { [ARGS]: { before: 'FN', after: 'TN' } }) : r));
    expect(compareReplay(committed, narrowed).removedOutcomes).toEqual([{ id: `GHSA-c#${SHELL}`, before: 'TP', after: 'TN' }]);
    expect(judge(narrowed, UPDATE)).toMatchObject({ ok: false, write: false });
    // Dropping the rule that was clean on the fix loses a TN: also held.
    const other = recorded.map((r) => (r.id === 'GHSA-c' ? advisory('GHSA-c', caught) : r));
    expect(compareReplay(committed, other).removedOutcomes).toEqual([{ id: `GHSA-c#${ARGS}`, before: 'FN', after: 'TN' }]);
    expect(judge(other, UPDATE).ok).toBe(false);
  });

  it('refuses to update when an advisory that was missed and falsely reported is dropped: that lifts both rates', () => {
    // GHSA-b is FN before and FP after: neither a detection nor a clean fix, and still a result.
    const dropped = recorded.filter((r) => r.id !== 'GHSA-b');
    expect(summarize(dropped).total.detection).toBeGreaterThan(summarize(recorded).total.detection ?? 1);
    expect(summarize(dropped).total.falseAlarm).toBeLessThan(summarize(recorded).total.falseAlarm ?? 0);
    expect(compareReplay(committed, dropped).removedOutcomes).toEqual([{ id: `GHSA-b#${SHELL}`, before: 'FN', after: 'FP' }]);
    const refused = judge(dropped, UPDATE);
    expect(refused).toMatchObject({ ok: false, write: false, problem: true });
    expect(refused.lines.join('\n')).toContain(`removed GHSA-b#${SHELL}: was FN before, FP after`);
    expect(judge(dropped, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true });
    expect(judge(dropped, CHECK).ok).toBe(false);
    // Out of scope makes no difference: its columns lose a result too.
    const out = buildReplayBaseline('p', [advisory('GHSA-a', caught), advisory('GHSA-o', wrong, 'out')], null);
    expect(judgeReplay(compareReplay(out, [advisory('GHSA-a', caught)]), NO_GATE, UPDATE).ok).toBe(false);
  });

  it('lets an update drop an advisory that was never linted, and still calls the baseline stale', () => {
    const never: Rules = { [SHELL]: { before: null, after: null } };
    const withNever = buildReplayBaseline('p', [...recorded, advisory('GHSA-n', never)], null);
    const comparison = compareReplay(withNever, recorded);
    expect(comparison).toMatchObject({ removed: [`GHSA-n#${SHELL}`], removedOutcomes: [], upToDate: false });
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
    expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
  });

  it('refuses to update when a scope is flipped from in to out, whatever the outcome', () => {
    for (const id of ['GHSA-a', 'GHSA-b']) {
      const flipped = recorded.map((r) => (r.id === id ? advisory(id, r.rules, 'out') : r));
      const comparison = compareReplay(committed, flipped);
      // Every outcome is unchanged: without the recorded scope the flip would not show at all.
      expect(comparison).toMatchObject({ regressions: [], improvements: [], added: [], removed: [], upToDate: false });
      expect(comparison.scopeChanges).toEqual([{ id, from: 'in', to: 'out' }]);
      const refused = judge(flipped, UPDATE);
      expect(refused).toMatchObject({ ok: false, write: false, problem: true });
      expect(refused.lines.join('\n')).toContain(`scope ${id}: in -> out`);
      expect(judge(flipped, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true });
      expect(judge(flipped, CHECK).ok).toBe(false);
    }
  });

  it('lets an update move a case into scope, and calls the baseline stale until then', () => {
    const out = buildReplayBaseline('p', [advisory('GHSA-a', caught, 'out')], null);
    const comparison = compareReplay(out, [advisory('GHSA-a', caught)]);
    expect(comparison.scopeChanges).toEqual([{ id: 'GHSA-a', from: 'out', to: 'in' }]);
    expect(comparison.upToDate).toBe(false);
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
    expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
  });

  it('calls a baseline without scopes out of date, so the next update records them', () => {
    const { scopes: _scopes, ...old } = committed;
    const comparison = compareReplay(old, recorded);
    // Every advisory is still in scope: nothing to refuse, only scopes to record.
    expect(comparison.scopeChanges.map((c) => `${c.from} -> ${c.to}`)).toEqual(['null -> in', 'null -> in', 'null -> in']);
    expect(comparison.upToDate).toBe(false);
    expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
    expect(compareReplay(buildReplayBaseline('p', recorded, old), recorded).upToDate).toBe(true);
  });

  it('calls a baseline that lacks one advisory\'s scope out of date, even when nothing else changed', () => {
    const { 'GHSA-a': _dropped, ...rest } = committed.scopes ?? {};
    const partial = { ...committed, scopes: rest };
    const comparison = compareReplay(partial, recorded);
    expect(comparison).toMatchObject({ regressions: [], improvements: [], added: [], removed: [], upToDate: false });
    expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
  });

  it('does not let a deleted scope, or a deleted scopes map, carry a flip to out', () => {
    const flipped = recorded.map((r) => (r.id === 'GHSA-a' ? advisory('GHSA-a', r.rules, 'out') : r));
    const { 'GHSA-a': _dropped, ...rest } = committed.scopes ?? {};
    const { scopes: _scopes, ...noMap } = committed;
    for (const baseline of [{ ...committed, scopes: rest }, noMap]) {
      const comparison = compareReplay(baseline, flipped);
      expect(comparison.scopeChanges).toContainEqual({ id: 'GHSA-a', from: null, to: 'out' });
      expect(comparison.upToDate).toBe(false);
      expect(judgeReplay(comparison, NO_GATE, CHECK).ok).toBe(false);
      const refused = judgeReplay(comparison, NO_GATE, UPDATE);
      expect(refused).toMatchObject({ ok: false, write: false, problem: true });
      expect(refused.lines.join('\n')).toContain('scope GHSA-a: not recorded -> out');
      expect(judgeReplay(comparison, NO_GATE, { ...UPDATE, allowRegressions: true })).toMatchObject({ ok: true, write: true });
    }
  });

  it('lets a new out-of-scope advisory in: it has no recorded outcome, so no scope to have flipped', () => {
    const added = [...recorded, advisory('GHSA-new', wrong, 'out')];
    const comparison = compareReplay(committed, added);
    expect(comparison).toMatchObject({ scopeChanges: [], added: [`GHSA-new#${SHELL}`], upToDate: false });
    expect(judgeReplay(comparison, NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true, problem: false });
    // The same holds against a baseline written before scopes were recorded.
    const { scopes: _scopes, ...noMap } = committed;
    expect(judgeReplay(compareReplay(noMap, added), NO_GATE, UPDATE)).toMatchObject({ ok: true, write: true });
  });

  it('records a summary of the outcomes it writes, not of a run that linted less', () => {
    const unfetched: ReplayResult = {
      ...advisory('GHSA-a', { [SHELL]: { before: null, after: null } }),
      problems: [{ side: 'after', path: 'lib/run.js', kind: 'unavailable', detail: 'not in the fetch cache' }],
    };
    const flaky = [unfetched, ...recorded.slice(1)];
    // This run alone has one detection fewer and one advisory not linted.
    expect(summarize(flaky).total).toMatchObject({ tp: committed.summary.total.tp - 1, unavailable: 1 });
    const updated = buildReplayBaseline('p', flaky, committed);
    expect(updated.outcomes).toEqual(committed.outcomes);
    expect(updated.summary).toEqual(committed.summary);
    // An advisory with nothing to carry over stays out of the totals.
    const fresh = buildReplayBaseline('p', flaky, null);
    expect(fresh.summary.total).toMatchObject({ tp: committed.summary.total.tp - 1, unavailable: 1 });
  });

  it('lists removed protection and scope changes in the report', () => {
    const edited = [advisory('GHSA-b', wrong, 'out'), recorded[2] as ReplayResult];
    const markdown = renderReplayMarkdown(edited, summarize(edited), compareReplay(committed, edited), '1.0.0');
    expect(markdown).toContain(`  - \`GHSA-a#${SHELL}\`: was TP before, TN after`);
    expect(markdown).toContain('  - `GHSA-b`: in -> out');
  });
});

describe('the lint container', () => {
  const OPTIONS = { image: 'oven/bun:pinned', marker: 'BENCH_REPLAY_CONTAINER', user: null };
  const hostPaths = (path: typeof win32, repoRoot: string): { repoRoot: string; cache: string; out: string } => ({
    repoRoot,
    cache: path.join(repoRoot, 'bench', 'out', 'replay-cache'),
    out: path.join(repoRoot, 'bench', 'out', 'replay'),
  });
  const WINDOWS = hostPaths(win32, 'C:\\Users\\dev\\Documents\\noctcore eslint');
  const UNIX = hostPaths(posix, '/home/dev/noctcore');
  /** The values of every `--flag` in the arguments. */
  const valuesOf = (args: readonly string[], flag: string): string[] => args.flatMap((arg, i) => (arg === flag ? [args[i + 1] ?? ''] : []));
  /** What the container runs: everything after the image. */
  const command = (args: readonly string[]): string[] => args.slice(args.indexOf(OPTIONS.image) + 1);

  it('mounts a Windows checkout at a fixed POSIX path, with the host path only as a mount source', () => {
    const args = lintContainerArgs(WINDOWS, OPTIONS);
    expect(valuesOf(args, '--mount')).toEqual([
      'type=bind,source=C:\\Users\\dev\\Documents\\noctcore eslint,target=/repo,readonly',
      'type=bind,source=C:\\Users\\dev\\Documents\\noctcore eslint\\bench\\out\\replay-cache,target=/replay/sources,readonly',
      'type=bind,source=C:\\Users\\dev\\Documents\\noctcore eslint\\bench\\out\\replay,target=/replay/out',
    ]);
    // `--volume C:\repo:C:\repo:ro` is what the daemon refused ("too many colons"): no volume flag, no host path as a target.
    expect(args).not.toContain('--volume');
    expect(args).not.toContain('-v');
    const outsideMounts = args.filter((arg) => !arg.startsWith('type=bind,'));
    expect(outsideMounts.filter((arg) => arg.includes('\\') || /[A-Za-z]:[\\/]/u.test(arg))).toEqual([]);
  });

  it('hands the container only POSIX paths, the same ones from any host', () => {
    for (const paths of [WINDOWS, UNIX]) {
      const args = lintContainerArgs(paths, OPTIONS);
      expect(valuesOf(args, '--workdir')).toEqual(['/repo']);
      expect(command(args)).toEqual(['bun', '/repo/bench/src/replay/cli.ts', 'lint', '--sources', '/replay/sources', '--out', '/replay/out']);
    }
    expect([CONTAINER_REPO, CONTAINER_SOURCES, CONTAINER_OUT, CONTAINER_CLI].every((path) => posix.isAbsolute(path) && !path.includes('\\'))).toBe(true);
    expect(valuesOf(lintContainerArgs(UNIX, OPTIONS), '--mount')[0]).toBe('type=bind,source=/home/dev/noctcore,target=/repo,readonly');
  });

  it('names a CLI path that exists in the repository it mounts', () => {
    const relative = posix.relative(CONTAINER_REPO, CONTAINER_CLI).split('/');
    expect(existsSync(join(import.meta.dirname, '..', '..', ...relative))).toBe(true);
  });

  it('keeps a host path with a comma or a quote one mount field', () => {
    expect(bindMount('/srv/a,b', '/repo', 'ro')).toBe('type=bind,"source=/srv/a,b",target=/repo,readonly');
    expect(bindMount('/srv/a"b', '/repo', 'rw')).toBe('type=bind,"source=/srv/a""b",target=/repo');
    // A colon needs nothing: fields are named, so it cannot be read as a separator.
    expect(bindMount('/srv/a:b', '/repo', 'ro')).toBe('type=bind,source=/srv/a:b,target=/repo,readonly');
  });

  it('refuses a mount target that is not an absolute POSIX path', () => {
    for (const target of ['C:\\repo', 'repo', WINDOWS.repoRoot]) expect(() => bindMount('/srv/repo', target, 'ro')).toThrow();
  });

  it('keeps the container locked down, and sets the user only where the host has one', () => {
    const args = lintContainerArgs(UNIX, { ...OPTIONS, user: '1000:1000' });
    for (const flag of ['--rm', '--read-only']) expect(args).toContain(flag);
    expect(valuesOf(args, '--network')).toEqual(['none']);
    expect(valuesOf(args, '--cap-drop')).toEqual(['ALL']);
    expect(valuesOf(args, '--security-opt')).toEqual(['no-new-privileges']);
    expect(valuesOf(args, '--user')).toEqual(['1000:1000']);
    expect(valuesOf(args, '--env')).toContain('BENCH_REPLAY_CONTAINER=1');
    // Only the output directory is writable.
    expect(valuesOf(args, '--mount').filter((mount) => !mount.endsWith(',readonly'))).toEqual(['type=bind,source=/home/dev/noctcore/bench/out/replay,target=/replay/out']);
    expect(lintContainerArgs(WINDOWS, OPTIONS)).not.toContain('--user');
  });
});
