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

import { isAdvisoryId, isCommitSha, isRepo, isSafeRelativePath, type Manifest, type ManifestEntry } from './manifest';

export type Side = 'before' | 'after';

export const SIDES: readonly Side[] = ['before', 'after'];

/** Larger files are bundles or generated code, not what a fix touches by hand. */
const MAX_BYTES = 2 * 1024 * 1024;
const RAW_HOST = 'raw.githubusercontent.com';
const CONCURRENCY = 8;
/** Tries per file: the first and two more, for a failure that a moment later may not be one. */
const MAX_ATTEMPTS = 3;
/** The wait before the second try; each later one waits twice as long. */
const RETRY_BASE_MS = 500;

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

/** The raw URL of one file at one commit, built only from validated parts. */
export function rawUrl(repo: string, commit: string, path: string): URL {
  if (!isRepo(repo) || !isCommitSha(commit) || !isSafeRelativePath(path)) {
    throw new Error(`refusing to build a URL from unvalidated parts: ${repo} ${commit} ${path}`);
  }
  const url = new URL(`https://${RAW_HOST}/`);
  url.pathname = `/${[...repo.split('/'), commit, ...path.split('/')].map(encodeURIComponent).join('/')}`;
  return url;
}

/** The part of `fetch` the replay uses, so a test can stand in for the network. */
export type Fetcher = (url: URL, init: RequestInit) => Promise<Response>;

/**
 * Reads a response body up to `max` bytes, or returns null when it is larger.
 * The body is read as a stream and the download is cancelled at the cap, so a
 * response with no (or a false) `content-length` never sits in memory whole.
 */
export async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export interface FetchOptions {
  readonly fetcher?: Fetcher;
  readonly maxBytes?: number;
  /** Tries per file, the first included. */
  readonly attempts?: number;
  /** Waits between tries; a test passes one that returns at once. */
  readonly wait?: (ms: number) => Promise<void>;
}

/** One try at a file: its bytes, or why not and whether another try could go differently. */
type Attempt = { readonly bytes: Uint8Array } | { readonly reason: string; readonly transient: boolean };

/** How Bun (`UnexpectedRedirect`) and Node (`fetch failed`, caused by `unexpected redirect`) reject under `redirect: 'error'`. */
function isRedirectError(error: unknown): boolean {
  const { code, message, cause } = error as { code?: unknown; message?: unknown; cause?: { message?: unknown } };
  return [code, message, cause?.message].some((part) => typeof part === 'string' && /redirect/iu.test(part));
}

/**
 * Only a failure that says nothing about the file is transient: a network
 * error or timeout, a rate limit (429) or a server error (5xx). A redirect, any
 * other status and a body over the cap are answers, and stay answers.
 */
async function attempt(url: URL, fetcher: Fetcher, maxBytes: number): Promise<Attempt> {
  const refused = (reason: string): Attempt => ({ reason, transient: false });
  try {
    // The origin is the fixed raw host; owner, repo, commit and path were validated by the caller. A pinned
    // commit's raw file is served directly, so any redirect is refused before it is followed.
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    // `redirect: 'error'` already rejects; this holds should a fetch implementation ignore it.
    if (response.redirected || (response.url !== '' && new URL(response.url).host !== RAW_HOST)) return refused(`redirected off ${RAW_HOST}`);
    if (!response.ok) return { reason: `HTTP ${response.status}`, transient: response.status === 429 || response.status >= 500 };
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > maxBytes) return refused(`larger than ${maxBytes} bytes`);
    const bytes = await readCapped(response, maxBytes);
    return bytes === null ? refused(`larger than ${maxBytes} bytes`) : { bytes };
  } catch (error) {
    return { reason: (error as Error).message, transient: !isRedirectError(error) };
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Fetches one file into the cache, trying a transient failure again a bounded
 * number of times with a doubling wait. When the tries run out the file is a
 * failure like any other: nothing is cached and the replay has no outcome for
 * its advisory. Exported for the tests.
 */
export async function fetchOne(entry: ManifestEntry, side: Side, path: string, root: string, options: FetchOptions = {}): Promise<FetchFailure | null> {
  const { fetcher = fetch, maxBytes = MAX_BYTES, attempts = MAX_ATTEMPTS, wait = pause } = options;
  const target = cachePath(root, entry.id, side, path);
  if (existsSync(target)) return null;
  const commit = side === 'before' ? entry.vulnerableCommit : entry.fixCommit;
  const url = rawUrl(entry.repo, commit, path);
  for (let tried = 1; ; tried++) {
    const result = await attempt(url, fetcher, maxBytes);
    if ('bytes' in result) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, result.bytes);
      return null;
    }
    if (!result.transient || tried >= attempts) {
      const tries = tried === 1 ? '' : ` (after ${tried} tries)`;
      return { id: entry.id, side, path, reason: `${result.reason}${tries}` };
    }
    await wait(RETRY_BASE_MS * 2 ** (tried - 1));
  }
}

/** Fetches every file of every entry at both commits into `root`; returns what could not be fetched. */
export async function fetchManifest(manifest: Manifest, root: string, options: FetchOptions = {}): Promise<FetchFailure[]> {
  const jobs = manifest.entries.flatMap((entry) =>
    entry.files.flatMap((file) => SIDES.map((side) => () => fetchOne(entry, side, file.path, root, options))),
  );
  const failures: FetchFailure[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (job === undefined) return;
      const failure = await job();
      if (failure !== null) failures.push(failure);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return failures.sort((a, b) => `${a.id}${a.path}${a.side}`.localeCompare(`${b.id}${b.path}${b.side}`));
}

/** One line on how the fetch went: the files that failed, of how many, across how many advisories. */
export function fetchSummary(manifest: Manifest, failures: readonly FetchFailure[]): string {
  const files = manifest.entries.reduce((count, entry) => count + entry.files.length * SIDES.length, 0);
  return `Fetch failures: ${failures.length} of ${files} file(s), in ${new Set(failures.map((f) => f.id)).size} of ${manifest.entries.length} advisories.`;
}
