/**
 * Streams the source archive of one pinned commit from codeload.github.com:
 * downloaded, unpacked and read in one pass, with nothing held whole. No
 * clone, no hooks, no submodules, no system `tar`. The archive must carry the
 * pinned SHA in its global pax header, so a wrong answer is never read as the
 * commit that was asked for.
 */
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { cappedChunks, download, RefusedDownload, type DownloadOptions } from './download';
import { isCommitSha, isRepo } from './replay/manifest';
import { readTar, type TarHandlers } from './tar';

const ARCHIVE_HOST = 'codeload.github.com';
/** Per try. All the tries of one stalled project together must leave the nightly job time to finish and report. */
export const ARCHIVE_TIMEOUT_MS = 3 * 60_000;
const MAX_COMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;

export interface ArchiveOptions extends DownloadOptions {
  readonly maxCompressedBytes?: number;
  readonly maxUnpackedBytes?: number;
}

/** The archive URL of one commit, built only from validated parts. */
export function archiveUrl(repo: string, commit: string): URL {
  if (!isRepo(repo) || !isCommitSha(commit)) throw new Error(`refusing to build a URL from unvalidated parts: ${repo} ${commit}`);
  return new URL(`https://${ARCHIVE_HOST}/${repo}/tar.gz/${commit}`);
}

/** Drops the `<repo>-<sha>/` folder every entry sits in; null for that folder itself. */
export function withoutTopFolder(name: string): string | null {
  const slash = name.indexOf('/');
  return slash === -1 ? null : name.slice(slash + 1);
}

/**
 * Downloads and reads the archive. `begin` runs once per try and returns that
 * try's handlers, so whatever an interrupted try left behind can be dropped.
 * Returns null, or why the archive could not be read.
 */
export async function fetchArchive(repo: string, commit: string, begin: () => TarHandlers, options: ArchiveOptions = {}): Promise<string | null> {
  const maxBytes = options.maxCompressedBytes ?? MAX_COMPRESSED_BYTES;
  const result = await download(
    archiveUrl(repo, commit),
    { host: ARCHIVE_HOST, maxBytes, timeoutMs: ARCHIVE_TIMEOUT_MS },
    async (response) => {
      const handlers = begin();
      let comment: string | null = null;
      await pipeline(Readable.from(cappedChunks(response, maxBytes)), createGunzip(), async (chunks: AsyncIterable<Uint8Array>) => {
        comment = await readTar(chunks, options.maxUnpackedBytes ?? MAX_UNPACKED_BYTES, handlers);
      });
      if (comment !== commit) throw new RefusedDownload(`the archive is of ${comment ?? 'an unnamed commit'}, not of ${commit}`);
      return null;
    },
    options,
  );
  return 'reason' in result ? result.reason : null;
}
