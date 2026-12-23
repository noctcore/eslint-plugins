/**
 * Fetches each project's archive at its pinned commit and writes the files the
 * run lints, and nothing else, into
 * `<cache>/<owner>__<name>/<sha>/<path>.fetched`. The suffix keeps the repo's
 * own `eslint .` and code scanners off them; the lint gives them their real
 * names back inside the container. `index.json` beside them lists what was
 * kept and counts what was skipped, and is written last: a folder without one
 * is an interrupted fetch.
 *
 * Commits are immutable, so a cached project is not fetched again unless its
 * paths or the selection rules changed.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import { fetchArchive, withoutTopFolder, type ArchiveOptions } from '../archive';
import { runLimited } from '../download';
import { isCommitSha, isRepo } from '../replay/manifest';
import type { TarHandlers } from '../tar';
import { isWritablePath, selectFile, SELECTION_RULES, type SkipReason } from './files';
import type { PrecisionProject } from './manifest';

const INDEX = 'index.json';
const CONCURRENCY = 3;

export type SkipCounts = Readonly<Partial<Record<SkipReason, number>>>;

export interface ProjectIndex {
  /** Hash of what the project's paths and the selection rules were when it was fetched. */
  readonly selection: string;
  /** Files to lint, sorted. */
  readonly sources: readonly string[];
  /** `package.json` files kept for the rules that look one up. */
  readonly manifests: readonly string[];
  readonly skipped: SkipCounts;
}

export interface ProjectFailure {
  readonly repo: string;
  readonly reason: string;
}

/** The project's folder in the cache, which is also the folder it is linted in. */
export function projectFolder(repo: string): string {
  if (!isRepo(repo)) throw new Error(`refusing an unsafe project name: ${repo}`);
  return repo.replace('/', '__');
}

/** Where one project's files live. Throws on anything that could leave `root`, next to the join it protects. */
export function projectRoot(root: string, project: Pick<PrecisionProject, 'repo' | 'commit'>): string {
  if (!isCommitSha(project.commit)) throw new Error(`refusing an unsafe commit: ${project.commit}`);
  return resolve(root, projectFolder(project.repo), project.commit);
}

/** Joins an archive path under `base`, refusing one that would leave it. */
export function pathInside(base: string, path: string): string {
  const target = resolve(base, ...path.split('/'));
  if (!isWritablePath(path) || !target.startsWith(resolve(base) + sep)) throw new Error(`refusing a path outside ${base}: ${path}`);
  return target;
}

/** The cached copy of one file. */
export function fetchedFile(root: string, project: Pick<PrecisionProject, 'repo' | 'commit'>, path: string): string {
  return pathInside(projectRoot(root, project), `${path}.fetched`);
}

function selectionOf(project: PrecisionProject): string {
  return createHash('sha256').update(JSON.stringify([project.paths, project.exclude, SELECTION_RULES])).digest('hex');
}

/** The index of a completely fetched project, or null when it has to be fetched (again). */
export function readIndex(root: string, project: PrecisionProject): ProjectIndex | null {
  const path = join(projectRoot(root, project), INDEX);
  if (!existsSync(path)) return null;
  const index = JSON.parse(readFileSync(path, 'utf8')) as ProjectIndex;
  return index.selection === selectionOf(project) ? index : null;
}

/** Fetches one project into the cache; returns why it could not be, or null. */
export async function fetchProject(project: PrecisionProject, root: string, options: ArchiveOptions = {}): Promise<ProjectFailure | null> {
  if (readIndex(root, project) !== null) return null;
  const base = projectRoot(root, project);
  const sources: string[] = [];
  const manifests: string[] = [];
  const skipped: Partial<Record<SkipReason, number>> = {};
  const count = (reason: SkipReason): void => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const begin = (): TarHandlers => {
    // Each try starts from an empty folder: a stale file must not outlive the index that listed it.
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    sources.length = 0;
    manifests.length = 0;
    for (const reason of Object.keys(skipped) as SkipReason[]) delete skipped[reason];
    const taken = new Set<string>();
    return {
      wants: (entry) => {
        const path = entry.type === 'directory' ? null : withoutTopFolder(entry.name);
        if (path === null) return false;
        const selection = selectFile(project, path, entry.size, entry.type === 'link');
        if (selection === null) return false;
        if (selection !== 'source' && selection !== 'manifest') {
          count(selection);
          return false;
        }
        // Two names that differ only by case are one file on macOS and Windows; every host keeps the first.
        if (taken.has(path.toLowerCase())) {
          count('case-collision');
          return false;
        }
        taken.add(path.toLowerCase());
        (selection === 'source' ? sources : manifests).push(path);
        return true;
      },
      file: (entry, bytes) => {
        const target = fetchedFile(root, project, withoutTopFolder(entry.name) ?? '');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      },
    };
  };
  const reason = await fetchArchive(project.repo, project.commit, begin, options);
  if (reason !== null) return { repo: project.repo, reason };
  if (sources.length === 0) return { repo: project.repo, reason: 'no source file under its paths' };
  const index: ProjectIndex = {
    selection: selectionOf(project),
    sources: [...sources].sort(),
    manifests: [...manifests].sort(),
    skipped: Object.fromEntries(Object.entries(skipped).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  writeFileSync(join(base, INDEX), `${JSON.stringify(index, null, 2)}\n`);
  return null;
}

/** Fetches every project; returns the ones that could not be, in manifest order. */
export async function fetchProjects(projects: readonly PrecisionProject[], root: string, options: ArchiveOptions = {}): Promise<ProjectFailure[]> {
  const results = await runLimited(projects.map((project) => () => fetchProject(project, root, options)), CONCURRENCY);
  return results.filter((failure) => failure !== null);
}
