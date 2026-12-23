import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { archiveUrl, ARCHIVE_TIMEOUT_MS } from '../src/archive';
import { MAX_ATTEMPTS, type Fetcher } from '../src/download';
import { fetchedFile, fetchProject, fetchProjects, projectRoot, readIndex } from '../src/precision/fetch';
import { isWritablePath, pathClass, selectFile } from '../src/precision/files';
import { ECOSYSTEMS, PrecisionManifestError, parsePrecisionManifest, readPrecisionManifest, type PrecisionProject } from '../src/precision/manifest';
import { parsePax, readTar, type TarEntry } from '../src/tar';
import { archive, entryBytes, paxRecord, SHA, TOP, type TarItem } from './tar-fixture';

function project(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { repo: 'owner/demo', commit: SHA, license: 'MIT', ecosystems: ['express'], paths: ['src'], note: 'A demo.', ...overrides };
}

function parsed(overrides: Record<string, unknown> = {}): PrecisionProject {
  return parsePrecisionManifest({ projects: [project(overrides)] })[0] as PrecisionProject;
}

function problemsOf(...projects: Record<string, unknown>[]): readonly string[] {
  try {
    parsePrecisionManifest({ projects });
    return [];
  } catch (error) {
    return (error as PrecisionManifestError).problems;
  }
}

describe('the precision manifest', () => {
  it.each([
    ['commit', 'main', '"commit" must be'],
    ['commit', SHA.toUpperCase(), '"commit" must be'],
    ['repo', 'owner/demo/extra', '"repo" must be'],
    ['license', 'AGPL-3.0', '"license" must be'],
    ['license', undefined, '"license" must be'],
    ['ecosystems', ['express', 'rails'], '"ecosystems" must list'],
    ['paths', ['src/../../etc'], '"paths" must list'],
    ['paths', ['/src'], '"paths" must list'],
    ['paths', [], '"paths" must list'],
    ['exclude', ['src\\gen'], '"exclude" must list'],
    ['note', ' ', '"note" must say'],
    ['path', 'src', '"path" is not a field'],
  ])('names the problem with %s = %j', (key, value, problem) => {
    expect(problemsOf(project({ [key]: value }))).toEqual([expect.stringContaining(problem)]);
  });

  it('accepts a whole repository, and refuses the same one twice in any case', () => {
    expect(problemsOf(project({ paths: ['.'] }))).toEqual([]);
    expect(problemsOf(project(), project({ repo: 'Owner/Demo' }))).toEqual([expect.stringContaining('listed twice')]);
  });

  it('holds at least 15 projects across every ecosystem', () => {
    const projects = readPrecisionManifest(join(import.meta.dirname, '..', 'precision', 'manifest.json'));
    expect(projects.length).toBeGreaterThanOrEqual(15);
    expect(new Set(projects.flatMap((p) => p.ecosystems))).toEqual(new Set(ECOSYSTEMS));
  });
});

describe('the tar reader', () => {
  async function* chunked(bytes: Buffer, size: number): AsyncGenerator<Uint8Array> {
    for (let at = 0; at < bytes.length; at += size) yield Promise.resolve(bytes.subarray(at, at + size));
  }
  const read = async (bytes: Buffer, size = 100, max = 1_000_000): Promise<{ comment: string | null; entries: TarEntry[]; files: Record<string, string> }> => {
    const entries: TarEntry[] = [];
    const files: Record<string, string> = {};
    const comment = await readTar(chunked(bytes, size), max, {
      wants: (entry) => {
        entries.push(entry);
        return !entry.name.endsWith('.skip');
      },
      file: (entry, content) => {
        files[entry.name] = content.toString('utf8');
      },
    });
    return { comment, entries, files };
  };

  it.each([1, 100, 512, 100_000])('reads names, types and bytes from chunks of %i', async (size) => {
    const long = `${TOP}/src/app/(main)/websites/[websiteId]/${'segment/'.repeat(12)}page é.tsx`;
    const result = await read(
      archive([{ name: `${TOP}/`, type: '5' }, { name: `${TOP}/a.js`, content: 'x'.repeat(513) }, { name: `${TOP}/b.skip`, content: 'zz' }, { name: long, content: 'ok' }, { name: `${TOP}/c.js`, content: '' }]),
      size,
    );
    expect(result.comment).toBe(SHA);
    expect(result.entries.map((e) => [e.name, e.type, e.size])).toEqual([
      [TOP, 'directory', 0],
      [`${TOP}/a.js`, 'file', 513],
      [`${TOP}/b.skip`, 'file', 2],
      [long, 'file', 2],
      [`${TOP}/c.js`, 'file', 0],
    ]);
    expect(result.files).toEqual({ [`${TOP}/a.js`]: 'x'.repeat(513), [long]: 'ok', [`${TOP}/c.js`]: '' });
  });

  it('joins the ustar prefix to the name', async () => {
    const result = await read(archive([{ name: 'x.js', prefix: `${TOP}/deep`, content: '1' }]));
    expect(result.files).toEqual({ [`${TOP}/deep/x.js`]: '1' });
  });

  it('names links as links and never asks for their bytes', async () => {
    const result = await read(archive([{ name: `${TOP}/l.js`, type: '2', link: '/etc/passwd' }, { name: `${TOP}/h.js`, type: '1', link: '../x' }]));
    expect(result.entries.map((e) => e.type)).toEqual(['link', 'link']);
    expect(result.files).toEqual({});
  });

  it.each<[string, TarItem[], string]>([
    ['a name that climbs', [{ name: `${TOP}/../x.js`, content: '1' }], 'leaves the archive'],
    ['a pax name that climbs', [{ name: 'x.js', pax: { path: '../../x.js' }, content: '1' }], 'leaves the archive'],
    ['an absolute name', [{ name: '/etc/x.js', content: '1' }], 'leaves the archive'],
    ['an empty segment', [{ name: `${TOP}//x.js`, content: '1' }], 'leaves the archive'],
    ['a NUL inside a name', [{ name: `${TOP}/x.js\0/../../y.js`, content: '1' }], 'holds a NUL'],
    ['a NUL inside a pax name', [{ name: 'x.js', pax: { path: `${TOP}/x\0.js` }, content: '1' }], 'leaves the archive'],
    ['a device', [{ name: `${TOP}/x.js`, type: '3' }], 'type "3"'],
  ])('refuses %s', async (_name, items, reason) => {
    await expect(read(archive(items))).rejects.toThrow(reason);
  });

  it('refuses a truncated archive, a missing end marker and a broken checksum', async () => {
    const whole = archive([{ name: `${TOP}/a.js`, content: 'x'.repeat(600) }]);
    for (const cut of [100, 700, 1536 + 200, whole.length - 1024, whole.length - 512]) await expect(read(whole.subarray(0, cut))).rejects.toThrow('truncated');
    const bad = Buffer.from(entryBytes({ name: `${TOP}/a.js` }));
    bad[0] = 0x7a;
    await expect(read(bad)).rejects.toThrow('checksum');
  });

  it('stops at the unpacked size cap', async () => {
    await expect(read(archive([{ name: `${TOP}/a.skip`, content: 'x'.repeat(5000) }]), 100, 3000)).rejects.toThrow('unpacks to more than 3000 bytes');
  });

  it('counts pax record lengths in bytes, and refuses a wrong one', () => {
    expect(parsePax(Buffer.from(paxRecord('path', 'é/=.js') + paxRecord('size', '3')))).toEqual(new Map([['path', 'é/=.js'], ['size', '3']]));
    for (const broken of ['99 path=a\n', '5 a\n', 'x path=a\n', '9 path=ab']) expect(() => parsePax(Buffer.from(broken))).toThrow('malformed');
  });
});

describe('choosing files', () => {
  const app = { paths: ['src', 'apps/web/app'], exclude: ['src/legacy'] };
  it.each([
    ['src/a.ts', 'source'],
    ['src/app/(main)/websites/[websiteId]/page.tsx', 'source'],
    ['apps/web/app/x.mjs', 'source'],
    ['apps/web/application/x.ts', null],
    ['other/a.ts', null],
    ['src/readme.md', null],
    ['src/legacy/a.ts', 'excluded'],
    ['src/a.d.ts', 'declaration'],
    ['src/jquery.min.js', 'minified'],
    ['src/icons.generated.ts', 'built-or-vendored'],
    ['src/x/dist/a.js', 'built-or-vendored'],
    ['src/node_modules/m/a.js', 'built-or-vendored'],
    ['src/a\\b.ts', 'unsafe-name'],
    ['src/a\u001b[2J.ts', 'unsafe-name'],
    ['src/csi\u009b31mX.ts', 'unsafe-name'],
    ['src/bidi\u202etxt.ts', 'unsafe-name'],
    ['src/line\u2028break.ts', 'unsafe-name'],
    ['src/RUN.JS', 'source'],
    ['package.json', 'manifest'],
    ['apps/web/package.json', 'manifest'],
    ['src/pkg/package.json', 'manifest'],
    ['apps/api/package.json', null],
    ['src/node_modules/m/package.json', null],
  ])('%s is %s', (path, selection) => {
    expect(selectFile(app, path, 10, false)).toBe(selection);
  });

  it('skips a link and an oversized file', () => {
    expect(selectFile(app, 'src/a.ts', 10, true)).toBe('link');
    expect(selectFile(app, 'src/a.ts', 1_000_001, false)).toBe('too-large');
    expect(selectFile({ paths: ['.'], exclude: [] }, 'deep/er/a.ts', 10, false)).toBe('source');
  });

  it('keeps Next.js route names writable and refuses what climbs or reads as something else', () => {
    expect(isWritablePath('app/(main)/[...slug]/@modal/page file.tsx')).toBe(true);
    for (const path of ['../a.ts', 'a/../../b.ts', '/a.ts', 'C:/a.ts', 'a//b.ts', 'a\0.ts', '', 'a/./b.ts']) expect(isWritablePath(path)).toBe(false);
  });

  it.each([
    ['src/server.ts', 'production'],
    ['src/config/app.config.ts', 'production'],
    ['src/auth.config.ts', 'production'],
    ['src/latest/contest.ts', 'production'],
    ['src/server.test.ts', 'support'],
    ['src/app.e2e-spec.ts', 'support'],
    ['src/__tests__/a.ts', 'support'],
    ['test/helper.js', 'support'],
    ['scripts/build.mjs', 'support'],
    ['src/Button.stories.tsx', 'support'],
    ['next.config.mjs', 'support'],
    ['packages/a/vite.config.ts', 'support'],
    ['.eslintrc.js', 'support'],
    ['jest-e2e.config.js', 'support'],
    ['electron.vite.config.ts', 'support'],
    ['vite.config.prod.ts', 'support'],
    ['src/next.ts', 'production'],
    ['src/jest.ts/config.ts', 'production'],
  ])('%s is %s code', (path, kind) => {
    expect(pathClass(path)).toBe(kind);
  });

  it('classifies a hostile name in no time', () => {
    const start = performance.now();
    for (const prefix of ['src/jest-', 'src/jest.setup-', 'src/.', 'src/']) pathClass(`${prefix}${'--'.repeat(20_000)}!`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('fetching a project', () => {
  const demo = parsed();
  const freshRoot = (): string => mkdtempSync(join(tmpdir(), 'noctcore-precision-fetch-'));
  const good: TarItem[] = [
    { name: `${TOP}/package.json`, content: '{}' },
    { name: `${TOP}/src/app/(main)/[id]/page.tsx`, content: 'export {};\n' },
    { name: `${TOP}/src/a.ts`, content: 'a' },
    { name: `${TOP}/src/A.ts`, content: 'other' },
    { name: `${TOP}/src/l.ts`, type: '2', link: 'a.ts' },
    { name: `${TOP}/src/big.ts`, content: 'x'.repeat(1_000_001) },
    { name: `${TOP}/README.md`, content: '# demo' },
  ];
  const answer = (bytes: Buffer): Response => new Response(Uint8Array.from(gzipSync(bytes)));
  const wait = (): Promise<void> => Promise.resolve();

  it('asks codeload for the pinned commit, refuses redirects, and keeps only the sources', async () => {
    const calls: [string, RequestInit['redirect']][] = [];
    const root = freshRoot();
    const fetcher: Fetcher = (url, init) => {
      calls.push([url.href, init.redirect]);
      return Promise.resolve(answer(archive(good)));
    };
    expect(await fetchProject(demo, root, { fetcher })).toBeNull();
    expect(calls).toEqual([[`https://codeload.github.com/owner/demo/tar.gz/${SHA}`, 'error']]);
    expect(readIndex(root, demo)).toMatchObject({
      sources: ['src/a.ts', 'src/app/(main)/[id]/page.tsx'],
      manifests: ['package.json'],
      skipped: { 'case-collision': 1, link: 1, 'too-large': 1 },
    });
    expect(readFileSync(fetchedFile(root, demo, 'src/app/(main)/[id]/page.tsx'), 'utf8')).toBe('export {};\n');
    expect(readFileSync(fetchedFile(root, demo, 'src/a.ts'), 'utf8')).toBe('a');
    expect(existsSync(join(projectRoot(root, demo), 'README.md.fetched'))).toBe(false);
    // A complete project is not asked for again, until its paths change.
    await fetchProject(demo, root, { fetcher });
    expect(calls).toHaveLength(1);
    await fetchProject(parsed({ exclude: ['src/app'] }), root, { fetcher });
    expect(calls).toHaveLength(2);
  });

  it.each<[string, () => Response, string]>([
    ['an archive of another commit', () => answer(archive(good, 'b'.repeat(40))), `is of ${'b'.repeat(40)}`],
    ['an archive that names no commit', () => answer(archive(good, null)), 'is of an unnamed commit'],
    ['an archive that climbs', () => answer(archive([{ name: `${TOP}/../../x.ts`, content: '1' }])), 'leaves the archive'],
    ['a 404', () => new Response('', { status: 404 }), 'HTTP 404'],
    ['no source under its paths', () => answer(archive([{ name: `${TOP}/lib/a.ts`, content: '1' }])), 'no source file under its paths'],
  ])('fails at once on %s, and leaves no index', async (_name, response, reason) => {
    let calls = 0;
    const root = freshRoot();
    const fetcher: Fetcher = () => {
      calls++;
      return Promise.resolve(response());
    };
    const failure = await fetchProject(demo, root, { fetcher, wait });
    expect(failure).toMatchObject({ repo: 'owner/demo', reason: expect.stringContaining(reason) as string });
    expect(calls).toBe(1);
    expect(readIndex(root, demo)).toBeNull();
  });

  it.each<[string, () => Buffer]>([
    ['a name that climbs', () => archive([{ name: `${TOP}/../\u009b31m\u202e.ts`, content: '1' }])],
    ['an entry type', () => archive([{ name: `${TOP}/a.ts`, type: '\u001b' }])],
    ['a commit comment', () => archive(good, '\u009b31m')],
  ])('shows no control character of %s it refuses', async (_name, bytes) => {
    const failure = await fetchProject(demo, freshRoot(), { fetcher: () => Promise.resolve(answer(bytes())), wait });
    expect(failure?.reason).toContain('?');
    expect(failure?.reason).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/u);
  });

  it.each([
    ['composed and decomposed', '\u00e9.ts', 'e\u0301.ts'],
    ['a sharp s and two', 'stra\u00dfe.ts', 'strasse.ts'],
    ['the two small sigmas', '\u03c3.ts', '\u03c2.ts'],
  ])('keeps the first of two names that are one file on some disks: %s', async (_name, first, second) => {
    const root = freshRoot();
    const items = [{ name: `${TOP}/src/${first}`, content: 'first' }, { name: `${TOP}/src/${second}`, content: 'second' }];
    expect(await fetchProject(demo, root, { fetcher: () => Promise.resolve(answer(archive(items))), wait })).toBeNull();
    expect(readIndex(root, demo)).toMatchObject({ sources: [`src/${first}`], skipped: { 'case-collision': 1 } });
    expect(readFileSync(fetchedFile(root, demo, `src/${first}`), 'utf8')).toBe('first');
  });

  it.each([
    [392, { sources: 2, skipped: {} }],
    [393, { sources: 2, skipped: {} }],
    [400, { sources: 2, skipped: {} }],
    [401, { sources: 1, skipped: { 'unsafe-name': 1 } }],
  ])('stores or skips a path of %i characters in one download', async (length, { sources, skipped }) => {
    const root = freshRoot();
    const folder = `src/${'folder/'.repeat(40)}`;
    const path = `${folder}${'x'.repeat(length - folder.length - 3)}.ts`;
    let calls = 0;
    const fetcher: Fetcher = () => {
      calls++;
      return Promise.resolve(answer(archive([{ name: `${TOP}/src/a.ts`, content: '1' }, { name: `${TOP}/${path}`, content: '2' }])));
    };
    expect(path).toHaveLength(length);
    expect(await fetchProject(demo, root, { fetcher, wait })).toBeNull();
    expect(calls).toBe(1);
    expect(readIndex(root, demo)?.sources).toHaveLength(sources);
    expect(readIndex(root, demo)?.skipped).toEqual(skipped);
  });

  it('stops at both size caps without a content-length', async () => {
    const fetcher: Fetcher = () => Promise.resolve(answer(archive(good)));
    expect((await fetchProject(demo, freshRoot(), { fetcher, wait, maxCompressedBytes: 100 }))?.reason).toBe('larger than 100 bytes');
    expect((await fetchProject(demo, freshRoot(), { fetcher, wait, maxUnpackedBytes: 5000 }))?.reason).toBe('unpacks to more than 5000 bytes');
  });

  it('tries a cut download again, from an empty folder', async () => {
    const root = freshRoot();
    // Not compressible, so a cut in the middle leaves whole entries behind.
    const noise = Array.from({ length: 4000 }, (_, i) => ((i * 2654435761) >>> 0).toString(36)).join('');
    const first = gzipSync(archive([{ name: `${TOP}/src/stale.ts`, content: noise }, { name: `${TOP}/src/z.ts`, content: noise }]));
    const answers = [new Response(Uint8Array.from(first.subarray(0, first.length - 200))), new Response('', { status: 503 }), answer(archive(good))];
    const failure = await fetchProject(demo, root, { fetcher: () => Promise.resolve(answers.shift() as Response), wait });
    expect(failure).toBeNull();
    expect(answers).toEqual([]);
    expect(existsSync(fetchedFile(root, demo, 'src/stale.ts'))).toBe(false);
    expect(readIndex(root, demo)?.sources).toHaveLength(2);
  });

  it('reports the projects that failed and fetches the rest', async () => {
    const other = parsed({ repo: 'owner/gone' });
    const root = freshRoot();
    const fetcher: Fetcher = (url) => Promise.resolve(url.pathname.includes('gone') ? new Response('', { status: 503 }) : answer(archive(good)));
    expect(await fetchProjects([other, demo], root, { fetcher, wait })).toEqual([{ repo: 'owner/gone', reason: 'HTTP 503 (after 3 tries)' }]);
    expect(readIndex(root, demo)).not.toBeNull();
  });

  it('keeps its index apart from the files, whatever an archive calls them', async () => {
    const root = freshRoot();
    const everything = parsed({ paths: ['.'] });
    const items = [{ name: `${TOP}/index.json/b.ts`, content: 'b' }, { name: `${TOP}/${SHA}.json/c.ts`, content: 'c' }];
    expect(await fetchProject(everything, root, { fetcher: () => Promise.resolve(answer(archive(items))), wait })).toBeNull();
    expect(readIndex(root, everything)?.sources).toEqual([`${SHA}.json/c.ts`, 'index.json/b.ts']);
  });

  it.each<[string, TarItem[], RegExp]>([
    ['a file named like a folder', [{ name: `${TOP}/src/a.ts`, content: '1' }, { name: `${TOP}/src/a.ts.fetched/b.ts`, content: '1' }], /^could not store src\/a\.ts\.fetched\/b\.ts: /u],
    ['a name too long for the disk', [{ name: `${TOP}/src/${'x'.repeat(300)}.ts`, content: '1' }], /^could not store src\/x+\.ts: /u],
  ])('reports %s once, without downloading again', async (_name, items, reason) => {
    let calls = 0;
    const fetcher: Fetcher = () => {
      calls++;
      return Promise.resolve(answer(archive(items)));
    };
    expect(await fetchProject(demo, freshRoot(), { fetcher, wait })).toMatchObject({ repo: 'owner/demo', reason: expect.stringMatching(reason) as string });
    expect(calls).toBe(1);
  });

  it('leaves the nightly job most of its time when one download stalls on every try', () => {
    const workflow = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'bench-precision.yml'), 'utf8');
    const minutes = Number(/timeout-minutes: (\d+)/u.exec(workflow)?.[1]);
    expect((MAX_ATTEMPTS * ARCHIVE_TIMEOUT_MS) / 60_000).toBeLessThanOrEqual(minutes / 3);
  });

  it('builds URLs and cache paths only from validated parts', () => {
    expect(() => archiveUrl('owner/demo', 'main')).toThrow();
    expect(() => archiveUrl('evil.com/x/y', SHA)).toThrow();
    expect(() => projectRoot('/cache', { repo: '../x', commit: SHA })).toThrow();
    expect(() => fetchedFile('/cache', demo, '../../x.ts')).toThrow();
  });

  it('fetches again when the index is of another selection', async () => {
    const root = freshRoot();
    let calls = 0;
    const fetcher: Fetcher = () => {
      calls++;
      return Promise.resolve(answer(archive(good)));
    };
    await fetchProject(demo, root, { fetcher });
    writeFileSync(`${projectRoot(root, demo)}.json`, JSON.stringify({ selection: 'older' }));
    await fetchProject(demo, root, { fetcher });
    expect(calls).toBe(2);
  });
});
