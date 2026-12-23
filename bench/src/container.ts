/**
 * The `docker run` arguments of every bench step that reads fetched
 * third-party files: no network, a read-only root, no capabilities, and one
 * writable output directory.
 *
 * The repository is mounted at a fixed POSIX path, not at its host path: a
 * Windows host path (`C:\work\repo`) is not a path inside a Linux container,
 * and as the target of a mount its drive colon reads as one more field. Every
 * path the container is handed is therefore built with `/`, from
 * {@link CONTAINER_REPO}, and never from a host path. The workspace's links
 * under `node_modules` are relative, so they resolve wherever the repository
 * is mounted.
 *
 * Mounts use `--mount`, whose fields are named, so a host path may hold a
 * colon or a drive letter without changing what the mount means.
 */
import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';

export const CONTAINER_REPO = '/repo';

/** oven/bun at the repo's Bun version, pinned by digest. */
export const BUN_IMAGE = 'oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895';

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

export interface Mount {
  /** Host path, in the host's own form. */
  readonly source: string;
  /** Absolute POSIX path in the container. */
  readonly target: string;
}

export interface IsolatedContainer {
  readonly image: string;
  /** Needed for an image or a binary that exists for one architecture only. */
  readonly platform?: string;
  /** `uid:gid` to run as, so the output belongs to the caller; null where the host has no such ids (Windows). */
  readonly user: string | null;
  /** As docker takes it: `2g`. */
  readonly memory: string;
  readonly processes: number;
  /** Size of the in-memory `/tmp`, in megabytes. */
  readonly tmpMegabytes: number;
  readonly env: Readonly<Record<string, string>>;
  readonly readOnly: readonly Mount[];
  /** The only writable mount. */
  readonly out: Mount;
  readonly workdir: string;
  readonly command: readonly string[];
}

/** `docker run ...` with no network, a read-only root, no capabilities and one writable mount. */
export function isolatedContainerArgs(options: IsolatedContainer): string[] {
  return [
    'run', '--rm',
    ...(options.platform === undefined ? [] : ['--platform', options.platform]),
    '--network', 'none',
    '--read-only',
    '--tmpfs', `/tmp:rw,noexec,nosuid,size=${options.tmpMegabytes}m`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', String(options.processes),
    '--memory', options.memory,
    ...(options.user === null ? [] : ['--user', options.user]),
    ...Object.entries({ ...options.env, HOME: '/tmp' }).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
    ...options.readOnly.flatMap((mount) => ['--mount', bindMount(mount.source, mount.target, 'ro')]),
    '--mount', bindMount(options.out.source, options.out.target, 'rw'),
    '--workdir', options.workdir,
    options.image,
    ...options.command,
  ];
}

export interface OfflineContainer extends Pick<IsolatedContainer, 'image' | 'user' | 'out' | 'tmpMegabytes' | 'command'> {
  /** The variable set to `1` that tells the CLI it runs in its container. */
  readonly marker: string;
  readonly repoRoot: string;
  /** The fetched files, mounted read-only. */
  readonly sources: Mount;
}

/** `docker run ...` for one offline step of this repository's own code. */
export function offlineContainerArgs(options: OfflineContainer): string[] {
  return isolatedContainerArgs({
    ...options,
    memory: '2g',
    processes: 256,
    env: { [options.marker]: '1', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', NO_COLOR: '1' },
    readOnly: [{ source: options.repoRoot, target: CONTAINER_REPO }, options.sources],
    workdir: CONTAINER_REPO,
  });
}

/** The `uid:gid` of this process, or null on a host without them. */
export function hostUser(): string | null {
  return typeof process.getuid === 'function' && typeof process.getgid === 'function' ? `${process.getuid()}:${process.getgid()}` : null;
}

/** Runs docker with an argument list and no shell, so a host path with spaces or quotes stays one argument on every platform. */
export function runDocker(args: readonly string[]): number {
  const result = spawnSync('docker', args, { stdio: 'inherit' });
  if (result.error !== undefined) {
    console.error(`docker could not start: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}
