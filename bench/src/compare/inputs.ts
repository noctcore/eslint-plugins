/**
 * What the comparison runs on and with (`bench/compare/inputs.json`): external
 * benchmarks, the rules Semgrep runs with and the CodeQL bundle, each pinned.
 * No code and no rule text is stored in the repository, only names.
 *
 * `fetchBenchmarks` downloads the cases. `writeSources` lays every input out under real
 * file names, because other tools choose files by extension:
 *
 *   open/        code under a licence CodeQL may be run on
 *   restricted/  replayed advisories of repositories with no such licence on record
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { fetchArchive, withoutTopFolder, type ArchiveOptions } from '../archive';
import { loadCorpus } from '../corpus';
import { cappedChunks, download, failedStatus, RefusedDownload, retrying, runLimited, type Attempt, type DownloadOptions } from '../download';
import { pathInside } from '../precision/fetch';
import { isWritablePath, printable } from '../precision/files';
import { LICENSES } from '../precision/manifest';
import { cachePath, fetchRaw, rawUrl, SIDES, type Side } from '../replay/fetch';
import { isCommitSha, isRepo, type Manifest } from '../replay/manifest';
import { classesOf, type ClassId } from './classes';

interface PinnedRepo {
  readonly repo: string;
  readonly commit: string;
  readonly license: string;
}

export interface Suite {
  readonly path: string;
  readonly extension: 'js' | 'ts';
  /** Files that wire the cases together, for a tool that follows calls across files. */
  readonly support: readonly string[];
}

export interface CompareInputs {
  readonly benchproctor: PinnedRepo & { readonly release: string; readonly root: string; readonly suites: readonly Suite[] };
  readonly codeqlTests: PinnedRepo & { readonly root: string; readonly files: readonly string[] };
  readonly semgrepRules: PinnedRepo & { readonly folders: readonly string[] };
  readonly codeql: { readonly version: string; readonly asset: string; readonly sha256: string };
  /** The SPDX id GitHub reports for each replayed repository, null when it reports none it knows. */
  readonly advisoryLicenses: Readonly<Record<string, string | null>>;
}

/** The OSI-approved licences among the replayed repositories. CodeQL's terms allow running it on such code only. */
const OSI_LICENSES: ReadonlySet<string> = new Set([...LICENSES, 'AGPL-3.0']);

const CONCURRENCY = 16;
const RELEASE_HOST = 'github.com';
/** Where GitHub serves release files from. */
const ASSET_HOST = 'release-assets.githubusercontent.com';
const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024;
const BUNDLE_TIMEOUT_MS = 10 * 60_000;
const REDIRECT_TIMEOUT_MS = 30_000;

export function parseInputs(raw: unknown): CompareInputs {
  const inputs = raw as CompareInputs;
  const problems: string[] = [];
  for (const key of ['benchproctor', 'codeqlTests', 'semgrepRules'] as const) {
    if (!isRepo(inputs[key].repo)) problems.push(`${key}.repo must be owner/repo`);
    if (!isCommitSha(inputs[key].commit)) problems.push(`${key}.commit must be a full 40-character lowercase SHA`);
  }
  if (!/^[0-9.]+$/u.test(inputs.benchproctor.release)) problems.push('benchproctor.release must be a dotted number');
  if (!/^[0-9.]+$/u.test(inputs.codeql.version)) problems.push('codeql.version must be a dotted number');
  if (!/^[a-z0-9.-]+$/u.test(inputs.codeql.asset)) problems.push('codeql.asset must be a file name');
  if (!/^[0-9a-f]{64}$/u.test(inputs.codeql.sha256)) problems.push('codeql.sha256 must be a SHA-256');
  const paths = [
    inputs.benchproctor.root,
    ...inputs.benchproctor.suites.flatMap((suite) => [suite.path, ...suite.support]),
    inputs.codeqlTests.root,
    ...inputs.codeqlTests.files,
    ...inputs.semgrepRules.folders,
  ];
  for (const path of paths) if (!isWritablePath(path)) problems.push(`"${path}" must be a relative path with no . or .. segment`);
  if (problems.length > 0) throw new Error(`bench/compare/inputs.json:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  return inputs;
}

export function readInputs(path: string): CompareInputs {
  return parseInputs(JSON.parse(readFileSync(path, 'utf8')));
}

/** One line of a BenchProctor answer key. */
export interface BenchProctorCase {
  /** `BenchmarkTest00001`. */
  readonly name: string;
  /** Under the suite's folder: `testcode/benchmark_test_00001.js`. */
  readonly file: string;
  readonly flaw: boolean;
  readonly classId: ClassId;
}

/** The cases of an answer key that fall in a compared class. A line that is neither a comment nor a case is refused. */
export function parseAnswerKey(csv: string, extension: string): BenchProctorCase[] {
  return csv.split(/\r?\n/u).flatMap((line) => {
    if (line === '' || line.startsWith('#')) return [];
    const match = /^(BenchmarkTest(\d{5})),[a-z_]+,(true|false),(\d+)(?:,|$)/u.exec(line);
    if (match === null) throw new Error(`not a line of a BenchProctor answer key: ${JSON.stringify(line.slice(0, 80))}`);
    const [, name = '', number = '', flaw, cwe] = match;
    const [classId] = classesOf([Number(cwe)]);
    return classId === undefined ? [] : [{ name, file: `testcode/benchmark_test_${number}.${extension}`, flaw: flaw === 'true', classId }];
  });
}

/** The cached copy of one benchmark file, under its commit and a name no tool takes for source. */
function cachedFile(cache: string, benchmark: 'benchproctor' | 'codeql', { commit }: PinnedRepo, path: string): string {
  return `${pathInside(join(cache, benchmark, commit), path)}.fetched`;
}

/** Where a suite's answer key is in the download cache. */
export function answerKeyPath(cache: string, inputs: CompareInputs, suite: Suite): string {
  return cachedFile(cache, 'benchproctor', inputs.benchproctor, `${suite.path}/expectedresults-${inputs.benchproctor.release}.csv`);
}

export interface InputFailure {
  readonly input: string;
  readonly reason: string;
}

/** Downloads both external benchmarks into `cache`, one raw file per request; returns what could not be. */
export async function fetchBenchmarks(inputs: CompareInputs, cache: string): Promise<InputFailure[]> {
  const fetchFile = async (pin: PinnedRepo & { root: string }, path: string, target: string): Promise<InputFailure | null> => {
    if (existsSync(target)) return null;
    const reason = await fetchRaw(rawUrl(pin.repo, pin.commit, `${pin.root}/${path}`, isWritablePath), target);
    return reason === null ? null : { input: `${pin.repo}/${path}`, reason };
  };
  const { benchproctor, codeqlTests } = inputs;
  const keys = await runLimited(
    benchproctor.suites.map((suite) => () => fetchFile(benchproctor, `${suite.path}/expectedresults-${benchproctor.release}.csv`, answerKeyPath(cache, inputs, suite))),
    CONCURRENCY,
  );
  const cases = benchproctor.suites.flatMap((suite) => {
    const key = answerKeyPath(cache, inputs, suite);
    if (!existsSync(key)) return [];
    const files = parseAnswerKey(readFileSync(key, 'utf8'), suite.extension).map((c) => c.file);
    return [...suite.support, ...files].map((file) => `${suite.path}/${file}`);
  });
  const files = await runLimited(
    [
      ...cases.map((path) => () => fetchFile(benchproctor, path, cachedFile(cache, 'benchproctor', benchproctor, path))),
      ...codeqlTests.files.map((path) => () => fetchFile(codeqlTests, path, cachedFile(cache, 'codeql', codeqlTests, path))),
    ],
    CONCURRENCY,
  );
  return [...keys, ...files].filter((failure) => failure !== null);
}

/** Where the pinned Semgrep rules are unpacked below `rules`: a folder of their commit. */
export function semgrepRulesPath(rules: string, inputs: CompareInputs): string {
  return join(rules, inputs.semgrepRules.commit);
}

/** Unpacks the YAML files of the pinned Semgrep rules below `rules`; returns why it could not, or null. */
export async function fetchSemgrepRules(inputs: CompareInputs, rules: string, options: ArchiveOptions = {}): Promise<string | null> {
  const target = semgrepRulesPath(rules, inputs);
  if (existsSync(target)) return null;
  const { repo, commit, folders } = inputs.semgrepRules;
  const partial = `${target}.partial`;
  const reason = await fetchArchive(repo, commit, () => {
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    return {
      wants: (entry) => {
        const path = withoutTopFolder(entry.name);
        if (entry.type !== 'file' || path === null || !/\.ya?ml$/u.test(path) || !folders.some((folder) => path.startsWith(`${folder}/`))) return false;
        if (!isWritablePath(path)) throw new RefusedDownload(`a rule file has an unsafe name: ${path}`);
        return true;
      },
      file: (entry, bytes) => {
        const file = pathInside(partial, withoutTopFolder(entry.name) ?? '');
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, bytes);
      },
    };
  }, options);
  // It may quote the archive: a name, an entry type, the commit it says it is of.
  if (reason !== null) return printable(reason);
  renameSync(partial, target);
  return null;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Asks where GitHub serves a release file from. The redirect is read by hand, and only one to the release file host is accepted. */
async function locateAsset(release: URL, options: DownloadOptions): Promise<Attempt<URL>> {
  try {
    const answer = await (options.fetcher ?? fetch)(release, { redirect: 'manual', signal: AbortSignal.timeout(REDIRECT_TIMEOUT_MS) });
    if (answer.status >= 400) return failedStatus(answer.status);
    const header = answer.headers.get('location') ?? '';
    const location = URL.canParse(header, release.href) ? new URL(header, release) : null;
    if (location?.protocol === 'https:' && location.host === ASSET_HOST) return { value: location };
    return { reason: `HTTP ${answer.status}, not a redirect to ${ASSET_HOST}`, transient: false };
  } catch (error) {
    return { reason: (error as Error).message, transient: true };
  }
}

/** Downloads the CodeQL bundle; returns why it could not, or null. The pinned SHA-256 decides whether it is the right one. */
export async function fetchCodeqlBundle(inputs: CompareInputs, target: string, options: DownloadOptions = {}): Promise<string | null> {
  const { version, asset, sha256 } = inputs.codeql;
  if (existsSync(target) && (await sha256Of(target)) === sha256) return null;
  const release = new URL(`https://${RELEASE_HOST}/github/codeql-action/releases/download/codeql-bundle-v${version}/${asset}`);
  const location = await retrying(() => locateAsset(release, options), options);
  if ('reason' in location) return location.reason;
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.partial`;
  const result = await download(
    location.value,
    { host: ASSET_HOST, maxBytes: MAX_BUNDLE_BYTES, timeoutMs: BUNDLE_TIMEOUT_MS },
    async (response) => {
      await pipeline(Readable.from(cappedChunks(response, MAX_BUNDLE_BYTES)), createWriteStream(partial));
      const actual = await sha256Of(partial);
      if (actual !== sha256) throw new RefusedDownload(`its SHA-256 is ${actual}, not ${sha256}`);
      return null;
    },
    options,
  );
  if ('reason' in result) return result.reason;
  renameSync(partial, target);
  return null;
}

/** Where an advisory's file is laid out, relative to the sources folder. `.mts` and `.cts` are linted as `.ts`, as in the replay. */
export function advisorySource(inputs: CompareInputs, repo: string, id: string, side: Side, path: string): string {
  const license = inputs.advisoryLicenses[repo] ?? null;
  const area = license !== null && OSI_LICENSES.has(license) ? 'open' : 'restricted';
  return `${area}/advisories/${id}/${side}/${path.replace(/\.[mc]ts$/u, '.ts')}`;
}

/** The corpus case's place in the sources folder: its real name, without `.case`. */
export function corpusSource(file: string): string {
  return `open/corpus/${file.slice(0, -'.case'.length)}`;
}

export interface SourcePlaces {
  readonly corpus: string;
  readonly replayCache: string;
  readonly compareCache: string;
}

/** One fetched file: where the cache holds it, and where the tools read it. */
interface InputFile {
  readonly cached: string;
  /** Relative to the sources folder. */
  readonly source: string;
  /** What the comparison loses without it. */
  readonly loss: string;
}

/** Every file the tools are given besides our corpus. A suite whose answer key was not fetched has only its helper files here. */
export function inputFiles(inputs: CompareInputs, manifest: Manifest, places: SourcePlaces): InputFile[] {
  const { benchproctor, codeqlTests } = inputs;
  const helper = 'a helper file, so the cases beside it were compared without it';
  const suites = benchproctor.suites.flatMap((suite) => {
    const file = (path: string, loss: string): InputFile => ({
      cached: cachedFile(places.compareCache, 'benchproctor', benchproctor, `${suite.path}/${path}`),
      source: `open/benchproctor/${suite.path}/${path}`,
      loss,
    });
    const key = answerKeyPath(places.compareCache, inputs, suite);
    const cases = existsSync(key) ? parseAnswerKey(readFileSync(key, 'utf8'), suite.extension) : [];
    return [...suite.support.map((path) => file(path, helper)), ...cases.map((c) => file(c.file, 'its case is left out'))];
  });
  const tests = codeqlTests.files.map((path) => ({
    cached: cachedFile(places.compareCache, 'codeql', codeqlTests, path),
    source: `open/codeql/${path}`,
    loss: path.endsWith('.json') ? helper : 'its marked lines are left out',
  }));
  const advisories = manifest.entries.flatMap((entry) =>
    entry.files.flatMap((file) =>
      SIDES.map((side) => ({
        cached: cachePath(places.replayCache, entry.id, side, file.path),
        source: advisorySource(inputs, entry.repo, entry.id, side, file.path),
        loss: 'its advisory is left out',
      })),
    ),
  );
  return [...suites, ...tests, ...advisories];
}

/** Lays out every fetched input and the corpus under `target`, which is emptied first. */
export function writeSources(inputs: CompareInputs, manifest: Manifest, places: SourcePlaces, target: string): void {
  rmSync(target, { recursive: true, force: true });
  const write = (path: string, content: string | Uint8Array): void => {
    const file = pathInside(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  for (const category of loadCorpus(places.corpus, ['security']).categories) {
    for (const testCase of category.cases) write(corpusSource(testCase.file), testCase.lintSource);
  }
  for (const { cached, source } of inputFiles(inputs, manifest, places)) if (existsSync(cached)) write(source, readFileSync(cached));
  // An empty list, so Semgrep reads a folder named `test` or `vendor` like the other tools do.
  writeFileSync(join(target, '.semgrepignore'), '');
}

/** Every file under `root`, relative to it and with `/`, sorted. */
export function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/** The JavaScript and TypeScript a tool is expected to read under `root`, relative to it. Declarations hold no code to report. */
export function sourceFiles(root: string): string[] {
  return filesUnder(root).filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && !/\.d\.[cm]?ts$/u.test(file));
}

/** One hash over the names and the bytes of every laid-out file: two runs with the same one were given the same code. */
export function sourcesDigest(root: string): string {
  const hash = createHash('sha256');
  for (const file of filesUnder(root)) hash.update(`${file}\0${createHash('sha256').update(readFileSync(join(root, file))).digest('hex')}\n`);
  return hash.digest('hex');
}

/** One hash over every file the download cache holds: it changes when a file was added, is missing or differs. */
export function cacheDigest(places: SourcePlaces): string {
  const folders = [places.replayCache, places.compareCache].map((root) => (existsSync(root) ? sourcesDigest(root) : ''));
  return createHash('sha256').update(folders.join('\n')).digest('hex');
}
