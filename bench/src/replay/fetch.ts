/**
 * Fetches the files a manifest names, at the two pinned commits, and nothing
 * else: one raw file per request from raw.githubusercontent.com. No clone, no
 * submodules, no hooks, no install, no redirect followed, and no more than
 * {@link MAX_BYTES} read of any body. A network error, a 429 or a 5xx is tried
 * again a couple of times; every other failure, and one that outlasts the
 * tries, is final. The bytes are written as `<path>.fetched`
 * so no tool that picks files by extension (the repo's own `eslint .`, code
 * scanners) treats them as source; the replay lints each under its real name.
 *
 * Commits are immutable, so a file already in the cache is not fetched again.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

import { download, readCapped, RefusedDownload, runLimited, type DownloadOptions } from '../download';
import { isAdvisoryId, isCommitSha, isRepo, isSafeRelativePath, type Manifest, type ManifestEntry } from './manifest';

export { readCapped, type Fetcher } from '../download';

export type Side = 'before' | 'after';

export const SIDES: readonly Side[] = ['before', 'after'];

/** Larger files are bundles or generated code, not what a fix touches by hand. */
const MAX_BYTES = 2 * 1024 * 1024;
const RAW_HOST = 'raw.githubusercontent.com';
const CONCURRENCY = 8;
const TIMEOUT_MS = 30_000;

export interface FetchFailure {
  readonly id: string;
  readonly side: Side;
  readonly path: string;
  readonly reason: string;
}

/**
 * Where a fetched file lives in the cache. Throws on anything that could leave
 * `root`, even though the manifest was already validated: the check sits next
 * to the join it protects.
 */
export function cachePath(root: string, id: string, side: Side, path: string): string {
  if (!isAdvisoryId(id) || !isSafeRelativePath(path)) {
    throw new Error(`refusing an unsafe cache path: ${id} ${path}`);
  }
  const base = resolve(root);
  const target = resolve(base, id, side, `${path}.fetched`);
  if (!target.startsWith(base + sep)) throw new Error(`refusing a cache path outside ${base}: ${target}`);
  return target;
}

/**
 * The raw URL of one file at one commit, built only from validated parts. Every
 * segment is encoded, so `isAllowed` may accept more names than the replay
 * does, as long as it refuses an empty, `.` or `..` segment.
 */
export function rawUrl(repo: string, commit: string, path: string, isAllowed: (path: string) => boolean = isSafeRelativePath): URL {
  if (!isRepo(repo) || !isCommitSha(commit) || !isAllowed(path)) {
    throw new Error(`refusing to build a URL from unvalidated parts: ${repo} ${commit} ${path}`);
  }
  const url = new URL(`https://${RAW_HOST}/`);
  url.pathname = `/${[...repo.split('/'), commit, ...path.split('/')].map(encodeURIComponent).join('/')}`;
  return url;
}

export interface FetchOptions extends DownloadOptions {
  readonly maxBytes?: number;
}

/** Downloads one raw file to `target`, creating its folder; returns why it could not, or null. */
export async function fetchRaw(url: URL, target: string, options: FetchOptions = {}): Promise<string | null> {
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const result = await download(
    url,
    { host: RAW_HOST, maxBytes, timeoutMs: TIMEOUT_MS },
    async (response) => {
      const bytes = await readCapped(response, maxBytes);
      if (bytes === null) throw new RefusedDownload(`larger than ${maxBytes} bytes`);
      return bytes;
    },
    options,
  );
  if ('reason' in result) return result.reason;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, result.value);
  return null;
}

/**
 * Fetches one file into the cache, trying a transient failure again a bounded
 * number of times with a doubling wait. When the tries run out the file is a
 * failure like any other: nothing is cached and the replay has no outcome for
 * its advisory. Exported for the tests.
 */
export async function fetchOne(entry: ManifestEntry, side: Side, path: string, root: string, options: FetchOptions = {}): Promise<FetchFailure | null> {
  const target = cachePath(root, entry.id, side, path);
  if (existsSync(target)) return null;
  const commit = side === 'before' ? entry.vulnerableCommit : entry.fixCommit;
  const reason = await fetchRaw(rawUrl(entry.repo, commit, path), target, options);
  return reason === null ? null : { id: entry.id, side, path, reason };
}

/** Fetches every file of every entry at both commits into `root`; returns what could not be fetched. */
export async function fetchManifest(manifest: Manifest, root: string, options: FetchOptions = {}): Promise<FetchFailure[]> {
  const jobs = manifest.entries.flatMap((entry) =>
    entry.files.flatMap((file) => SIDES.map((side) => () => fetchOne(entry, side, file.path, root, options))),
  );
  const failures = (await runLimited(jobs, CONCURRENCY)).filter((failure) => failure !== null);
  return failures.sort((a, b) => `${a.id}${a.path}${a.side}`.localeCompare(`${b.id}${b.path}${b.side}`));
}

/** One line on how the fetch went: the files that failed, of how many, across how many advisories. */
export function fetchSummary(manifest: Manifest, failures: readonly FetchFailure[]): string {
  const files = manifest.entries.reduce((count, entry) => count + entry.files.length * SIDES.length, 0);
  return `Fetch failures: ${failures.length} of ${files} file(s), in ${new Set(failures.map((f) => f.id)).size} of ${manifest.entries.length} advisories.`;
}
