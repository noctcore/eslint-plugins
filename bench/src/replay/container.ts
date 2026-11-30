/**
 * The `docker run` arguments of the replay's lint step.
 *
 * The repository is mounted at a fixed POSIX path, not at its host path: a
 * Windows host path (`C:\work\repo`) is not a path inside a Linux container,
 * and as the target of a mount its drive colon reads as one more field. Every
 * path the container is handed is therefore built here with `/`, from
 * {@link CONTAINER_REPO}, and never from a host path. The workspace's links
 * under `node_modules` are relative, so they resolve wherever the repository
 * is mounted.
 *
 * Mounts use `--mount`, whose fields are named, so a host path may hold a
 * colon or a drive letter without changing what the mount means.
 */
import { posix } from 'node:path';

export const CONTAINER_REPO = '/repo';
export const CONTAINER_SOURCES = '/replay/sources';
export const CONTAINER_OUT = '/replay/out';

/** The replay CLI as the container sees it. */
export const CONTAINER_CLI = posix.join(CONTAINER_REPO, 'bench', 'src', 'replay', 'cli.ts');

/** One field of a `--mount` value. The value is CSV, so a field holding a comma or a quote is quoted. */
function mountField(field: string): string {
  return /[",]/u.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

/**
 * The value of `--mount` for a bind mount of a host directory. The host path
 * is passed through untouched, in the host's own form (`/home/me/repo`,
 * `C:\work\repo`); the target is a POSIX path in the container.
 */
export function bindMount(source: string, target: string, access: 'ro' | 'rw'): string {
  if (!posix.isAbsolute(target)) throw new Error(`a mount target must be an absolute POSIX path: ${target}`);
  const fields = ['type=bind', `source=${source}`, `target=${target}`, ...(access === 'ro' ? ['readonly'] : [])];
  return fields.map(mountField).join(',');
}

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
  return [
    'run', '--rm',
    '--network', 'none',
    '--read-only',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '256',
    '--memory', '2g',
    ...(options.user === null ? [] : ['--user', options.user]),
    '--env', `${options.marker}=1`,
    '--env', 'HOME=/tmp',
    '--env', 'BUN_RUNTIME_TRANSPILER_CACHE_PATH=0',
    '--env', 'NO_COLOR=1',
    '--mount', bindMount(paths.repoRoot, CONTAINER_REPO, 'ro'),
    '--mount', bindMount(paths.cache, CONTAINER_SOURCES, 'ro'),
    '--mount', bindMount(paths.out, CONTAINER_OUT, 'rw'),
    '--workdir', CONTAINER_REPO,
    options.image,
    'bun', CONTAINER_CLI, 'lint', '--sources', CONTAINER_SOURCES, '--out', CONTAINER_OUT,
  ];
}
