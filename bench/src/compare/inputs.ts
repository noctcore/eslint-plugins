/**
 * What the comparison runs on and with (`bench/compare/inputs.json`): external
 * benchmarks, the rules Semgrep runs with and the CodeQL bundle, each pinned.
 * No code and no rule text is stored in the repository, only names.
 *
 * `fetchInputs` downloads them. `writeSources` lays every input out under real
 * file names, because other tools choose files by extension:
 *
 *   open/        code under a licence CodeQL may be run on
 *   restricted/  replayed advisories of repositories with no such licence on record
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { fetchArchive, withoutTopFolder } from '../archive';
import { loadCorpus } from '../corpus';
import { cappedChunks, download, RefusedDownload, runLimited, type DownloadOptions } from '../download';
import { pathInside } from '../precision/fetch';
import { isWritablePath } from '../precision/files';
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

/** The cached copy of one benchmark file, under a name no tool takes for source. */
function cachedFile(cache: string, benchmark: 'benchproctor' | 'codeql', path: string): string {
  return `${pathInside(join(cache, benchmark), path)}.fetched`;
}

/** Where a suite's answer key is in the download cache. */
export function answerKeyPath(cache: string, inputs: CompareInputs, suite: Suite): string {
  return cachedFile(cache, 'benchproctor', `${suite.path}/expectedresults-${inputs.benchproctor.release}.csv`);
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
      ...cases.map((path) => () => fetchFile(benchproctor, path, cachedFile(cache, 'benchproctor', path))),
      ...codeqlTests.files.map((path) => () => fetchFile(codeqlTests, path, cachedFile(cache, 'codeql', path))),
    ],
    CONCURRENCY,
  );
  return [...keys, ...files].filter((failure) => failure !== null);
}

/** Unpacks the YAML files of the pinned Semgrep rules into `target`; returns why it could not, or null. */
export async function fetchSemgrepRules(inputs: CompareInputs, target: string): Promise<string | null> {
  if (existsSync(target)) return null;
  const { repo, commit, folders } = inputs.semgrepRules;
  const partial = `${target}.partial`;
  const reason = await fetchArchive(repo, commit, () => {
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    return {
      wants: (entry) => {
        const path = withoutTopFolder(entry.name);
        return entry.type === 'file' && path !== null && /\.ya?ml$/u.test(path) && folders.some((folder) => path.startsWith(`${folder}/`));
      },
      file: (entry, bytes) => {
        const file = pathInside(partial, withoutTopFolder(entry.name) ?? '');
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, bytes);
      },
    };
  });
  if (reason === null) renameSync(partial, target);
  return reason;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * Downloads the CodeQL bundle; returns why it could not, or null. GitHub
 * answers a release URL with a redirect to its file host, so that one is read
 * by hand and only that host is accepted; the pinned SHA-256 decides.
 */
export async function fetchCodeqlBundle(inputs: CompareInputs, target: string, options: DownloadOptions = {}): Promise<string | null> {
  const { version, asset, sha256 } = inputs.codeql;
  if (existsSync(target) && (await sha256Of(target)) === sha256) return null;
  const release = new URL(`https://${RELEASE_HOST}/github/codeql-action/releases/download/codeql-bundle-v${version}/${asset}`);
  const answer = await (options.fetcher ?? fetch)(release, { redirect: 'manual', signal: AbortSignal.timeout(BUNDLE_TIMEOUT_MS) });
  const location = new URL(answer.headers.get('location') ?? '', release);
  if (location.protocol !== 'https:' || location.host !== ASSET_HOST) return `HTTP ${answer.status}, not a redirect to ${ASSET_HOST}`;
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.partial`;
  const result = await download(
    location,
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

/** Lays out every fetched input and the corpus under `target`, which is emptied first. */
export function writeSources(inputs: CompareInputs, manifest: Manifest, places: SourcePlaces, target: string): void {
  rmSync(target, { recursive: true, force: true });
  const write = (path: string, content: string | Uint8Array): void => {
    const file = pathInside(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const copy = (from: string, path: string): void => {
    if (existsSync(from)) write(path, readFileSync(from));
  };
  for (const category of loadCorpus(places.corpus, ['security']).categories) {
    for (const testCase of category.cases) write(corpusSource(testCase.file), testCase.lintSource);
  }
  for (const suite of inputs.benchproctor.suites) {
    const key = answerKeyPath(places.compareCache, inputs, suite);
    const cases = existsSync(key) ? parseAnswerKey(readFileSync(key, 'utf8'), suite.extension).map((c) => c.file) : [];
    for (const file of [...suite.support, ...cases]) {
      const path = `${suite.path}/${file}`;
      copy(cachedFile(places.compareCache, 'benchproctor', path), `open/benchproctor/${path}`);
    }
  }
  for (const path of inputs.codeqlTests.files) copy(cachedFile(places.compareCache, 'codeql', path), `open/codeql/${path}`);
  for (const entry of manifest.entries) {
    for (const file of entry.files) {
      for (const side of SIDES) copy(cachePath(places.replayCache, entry.id, side, file.path), advisorySource(inputs, entry.repo, entry.id, side, file.path));
    }
  }
  // An empty list, so Semgrep reads a folder named `test` or `vendor` like the other tools do.
  writeFileSync(join(target, '.semgrepignore'), '');
}
