/**
 * The download rules every bench fetch shares: one fixed host, no redirect
 * followed, a cap on the bytes read, a timeout, and a few more tries for a
 * failure that says nothing about the file itself.
 */

/** The part of `fetch` the bench uses, so a test can stand in for the network. */
export type Fetcher = (url: URL, init: RequestInit) => Promise<Response>;

/** Tries per file: the first and two more, for a failure that a moment later may not be one. */
export const MAX_ATTEMPTS = 3;
/** The wait before the second try; each later one waits twice as long. */
const RETRY_BASE_MS = 500;

/** An answer about the content (too large, not what was pinned): another try would get the same one. */
export class RefusedDownload extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefusedDownload';
  }
}

export interface DownloadOptions {
  readonly fetcher?: Fetcher;
  /** Tries per file, the first included. */
  readonly attempts?: number;
  /** Waits between tries; a test passes one that returns at once. */
  readonly wait?: (ms: number) => Promise<void>;
}

export interface DownloadLimits {
  /** The only host an answer may come from. */
  readonly host: string;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

/** One try: what was read, or why not and whether another try could go differently. */
export type Attempt<T> = { readonly value: T } | { readonly reason: string; readonly transient: boolean };

/**
 * Yields a body's chunks and throws {@link RefusedDownload} once more than
 * `max` bytes arrive. The download is cancelled at the cap, so a response with
 * no (or a false) `content-length` never sits in memory whole.
 */
export async function* cappedChunks(response: Response, max: number): AsyncGenerator<Uint8Array> {
  if (response.body === null) return;
  const reader = response.body.getReader();
  let size = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new RefusedDownload(`larger than ${max} bytes`);
      yield value;
    }
    finished = true;
  } finally {
    // A consumer that stops early, or the cap: tell the server to stop sending.
    if (!finished) await reader.cancel().catch(() => undefined);
  }
}

/** Reads a response body up to `max` bytes, or returns null when it is larger. */
export async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of cappedChunks(response, max)) chunks.push(chunk);
  } catch (error) {
    if (error instanceof RefusedDownload) return null;
    throw error;
  }
  return Uint8Array.from(Buffer.concat(chunks));
}

/** How Bun (`UnexpectedRedirect`) and Node (`fetch failed`, caused by `unexpected redirect`) reject under `redirect: 'error'`. */
function isRedirectError(error: unknown): boolean {
  const { code, message, cause } = error as { code?: unknown; message?: unknown; cause?: { message?: unknown } };
  return [code, message, cause?.message].some((part) => typeof part === 'string' && /redirect/iu.test(part));
}

/** An HTTP error as a failed try: a rate limit or a server error may be gone the next time, any other status will not. */
export function failedStatus(status: number): Attempt<never> {
  return { reason: `HTTP ${status}`, transient: status === 429 || status >= 500 };
}

/**
 * Only a failure that says nothing about the file is transient: a network
 * error or timeout, a rate limit (429) or a server error (5xx). A redirect, any
 * other status and a refused body are answers, and stay answers.
 */
async function attempt<T>(url: URL, limits: DownloadLimits, fetcher: Fetcher, read: (response: Response) => Promise<T>): Promise<Attempt<T>> {
  const refused = (reason: string): Attempt<T> => ({ reason, transient: false });
  try {
    // The caller built the URL on a fixed host from validated parts. A pinned commit is served directly,
    // so any redirect is refused before it is followed.
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(limits.timeoutMs) });
    // `redirect: 'error'` already rejects; this holds should a fetch implementation ignore it.
    if (response.redirected || (response.url !== '' && new URL(response.url).host !== limits.host)) return refused(`redirected off ${limits.host}`);
    if (!response.ok) return failedStatus(response.status);
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > limits.maxBytes) return refused(`larger than ${limits.maxBytes} bytes`);
    return { value: await read(response) };
  } catch (error) {
    return { reason: (error as Error).message, transient: !(error instanceof RefusedDownload) && !isRedirectError(error) };
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Runs `once` until it succeeds or fails for good, a transient failure a bounded number of times with a doubling wait. */
export async function retrying<T>(once: () => Promise<Attempt<T>>, options: DownloadOptions = {}): Promise<{ readonly value: T } | { readonly reason: string }> {
  const { attempts = MAX_ATTEMPTS, wait = pause } = options;
  for (let tried = 1; ; tried++) {
    const result = await once();
    if ('value' in result) return result;
    if (!result.transient || tried >= attempts) {
      return { reason: `${result.reason}${tried === 1 ? '' : ` (after ${tried} tries)`}` };
    }
    await wait(RETRY_BASE_MS * 2 ** (tried - 1));
  }
}

/**
 * Requests `url` and hands the response to `read`, trying as {@link retrying}
 * does. `read` runs once per try, so it must start from nothing each time; it
 * throws {@link RefusedDownload} for content no other try would change.
 */
export async function download<T>(
  url: URL,
  limits: DownloadLimits,
  read: (response: Response) => Promise<T>,
  options: DownloadOptions = {},
): Promise<{ readonly value: T } | { readonly reason: string }> {
  return retrying(() => attempt(url, limits, options.fetcher ?? fetch, read), options);
}

/** Runs the jobs, at most `limit` at a time, and returns their results in job order. */
export async function runLimited<T>(jobs: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      if (job !== undefined) results[index] = await job();
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}
