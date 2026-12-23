/** The `docker run` arguments of the replay's lint step, on the shared offline container. */
import { posix } from 'node:path';

import { CONTAINER_REPO, offlineContainerArgs } from '../container';

export { bindMount, CONTAINER_REPO } from '../container';

export const CONTAINER_SOURCES = '/replay/sources';
export const CONTAINER_OUT = '/replay/out';

/** The replay CLI as the container sees it. */
export const CONTAINER_CLI = posix.join(CONTAINER_REPO, 'bench', 'src', 'replay', 'cli.ts');

export interface ContainerPaths {
  /** Host paths, in the host's own form. */
  readonly repoRoot: string;
  readonly cache: string;
  readonly out: string;
}

export interface ContainerOptions {
  readonly image: string;
  /** The variable that tells the CLI it runs in the replay container. */
  readonly marker: string;
  /** `uid:gid` to run as, so the output belongs to the caller; null where the host has no such ids (Windows). */
  readonly user: string | null;
}

/** `docker run ...` for the lint step: no network, read-only everything but the output directory. */
export function lintContainerArgs(paths: ContainerPaths, options: ContainerOptions): string[] {
  return offlineContainerArgs({
    ...options,
    repoRoot: paths.repoRoot,
    sources: { source: paths.cache, target: CONTAINER_SOURCES },
    out: { source: paths.out, target: CONTAINER_OUT },
    tmpMegabytes: 64,
    command: ['bun', CONTAINER_CLI, 'lint', '--sources', CONTAINER_SOURCES, '--out', CONTAINER_OUT],
  });
}
