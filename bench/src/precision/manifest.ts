/**
 * The precision run's project list: open-source repositories at a pinned
 * commit, and which of their folders are linted. No code is stored.
 *
 * Every field is validated before anything is fetched or joined to a path, and
 * a manifest with any problem is refused whole.
 */
import { readFileSync } from 'node:fs';

import { isCommitSha, isRepo } from '../replay/manifest';
import { isContainedPath } from '../tar';

export const ECOSYSTEMS = ['express', 'koa', 'nest', 'prisma', 'next', 'react', 'electron', 'three'] as const;

export type Ecosystem = (typeof ECOSYSTEMS)[number];

/** SPDX ids of the licences a project may carry: OSI approved, and free of terms on reading or analysing the code. */
export const LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'MPL-2.0'] as const;

export interface PrecisionProject {
  /** `owner/repo` on GitHub; also the project's name everywhere. */
  readonly repo: string;
  readonly commit: string;
  readonly license: (typeof LICENSES)[number];
  readonly ecosystems: readonly Ecosystem[];
  /** The folders to lint, relative to the repository root; `.` is the whole repository. */
  readonly paths: readonly string[];
  /** Folders or files under `paths` to leave out. */
  readonly exclude: readonly string[];
  /** What the project is, and why anything is excluded. */
  readonly note: string;
}

export class PrecisionManifestError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The precision manifest has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'PrecisionManifestError';
  }
}

function isListOf<T extends string>(value: unknown, accepts: (item: string) => item is T): value is T[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && accepts(item));
}

function oneOf<T extends string>(allowed: readonly T[]): (item: string) => item is T {
  return (item): item is T => (allowed as readonly string[]).includes(item);
}

const KEYS: ReadonlySet<string> = new Set(['repo', 'commit', 'license', 'ecosystems', 'paths', 'exclude', 'note']);

function validateProject(raw: unknown, index: number, problems: string[]): PrecisionProject | null {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const { repo, commit, license, ecosystems, paths, exclude = [], note } = value;
  const label = `projects[${index}]${typeof repo === 'string' ? ` (${repo})` : ''}`;
  const before = problems.length;
  const isPath = (item: string): item is string => isContainedPath(item) && !item.includes('\\');
  for (const key of Object.keys(value)) if (!KEYS.has(key)) problems.push(`${label}: "${key}" is not a field`);
  if (typeof repo !== 'string' || !isRepo(repo)) problems.push(`${label}: "repo" must be owner/repo`);
  if (typeof commit !== 'string' || !isCommitSha(commit)) problems.push(`${label}: "commit" must be a full 40-character lowercase SHA`);
  if (typeof license !== 'string' || !oneOf(LICENSES)(license)) problems.push(`${label}: "license" must be one of ${LICENSES.join(', ')}`);
  if (!isListOf(ecosystems, oneOf(ECOSYSTEMS)) || ecosystems.length === 0) problems.push(`${label}: "ecosystems" must list at least one of ${ECOSYSTEMS.join(', ')}`);
  if (!isListOf(paths, (item): item is string => item === '.' || isPath(item)) || paths.length === 0) {
    problems.push(`${label}: "paths" must list folders relative to the repository, with /, and no . or .. segment (or "." alone for all of it)`);
  }
  if (!isListOf(exclude, isPath)) problems.push(`${label}: "exclude" must list paths relative to the repository, with /, and no . or .. segment`);
  if (typeof note !== 'string' || note.trim() === '') problems.push(`${label}: "note" must say what the project is`);
  if (problems.length > before) return null;
  return { repo, commit, license, ecosystems, paths, exclude, note } as PrecisionProject;
}

/** Validates a parsed manifest and throws a {@link PrecisionManifestError} listing every problem at once. */
export function parsePrecisionManifest(raw: unknown): readonly PrecisionProject[] {
  const list = (raw as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(list)) throw new PrecisionManifestError(['the manifest must be { "projects": [...] }']);
  const problems: string[] = [];
  const projects = list.map((item, index) => validateProject(item, index, problems)).filter((project) => project !== null);
  const seen = new Set<string>();
  for (const { repo } of projects) {
    // GitHub names ignore case, and the cache folder may too.
    if (seen.has(repo.toLowerCase())) problems.push(`${repo}: listed twice`);
    seen.add(repo.toLowerCase());
  }
  if (problems.length > 0) throw new PrecisionManifestError(problems);
  return projects;
}

export function readPrecisionManifest(path: string): readonly PrecisionProject[] {
  return parsePrecisionManifest(JSON.parse(readFileSync(path, 'utf8')));
}
