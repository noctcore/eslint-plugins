import path from 'node:path';

import { createFileCache, findRepoRoot, type TSESLint } from '@noctcore/eslint-utils';

/*
 * Some defects exist only from a certain three.js release on: an API that is
 * fine on r170 prints a deprecation warning on r183. The rules for those read
 * the version the project uses, in this order:
 *
 * 1. the rule's own option (`threeVersion`, `fiberVersion`), when set;
 * 2. the range the project declares: the nearest `package.json`, from the
 *    linted file's directory up to the workspace root, that lists the package
 *    in any dependency field. The lowest version the range allows counts, so a
 *    library that still supports an older release is not told to drop an API
 *    that release needs;
 * 3. the installed copy: the nearest `node_modules/<package>/package.json` on
 *    the same walk, when no manifest declares a range that can be read (a
 *    `catalog:` or `workspace:` protocol, a tag such as `latest`, a URL).
 *
 * When none of the three gives a version the answer is null, and a gated rule
 * reports nothing.
 */

/** The `major.minor` a version or the low end of a range starts at. */
export interface VersionFloor {
  readonly major: number;
  readonly minor: number;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

const COMPARATOR = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?(?:[-+][0-9A-Za-z.+-]*)?$/u;

/** `1.2`, `x` or nothing as a number: a wildcard or a missing part is the lowest it can stand for. */
function part(text: string | undefined): number {
  return text === undefined || !/^\d+$/u.test(text) ? 0 : Number(text);
}

function isLower(a: VersionFloor, b: VersionFloor): boolean {
  return a.major < b.major || (a.major === b.major && a.minor < b.minor);
}

/** The lowest version one `||` alternative allows, or null when it cannot be read. */
function alternativeFloor(alternative: string): VersionFloor | null {
  // `1.2.3 - 2.0.0` starts at its left side.
  const text = alternative.replace(/\s+-\s+.*$/u, '').replace(/(\^|~|>=|<=|>|<|=)\s+/gu, '$1').trim();
  let floor: VersionFloor = { major: 0, minor: 0 };
  if (text === '') return floor;
  for (const comparator of text.split(/\s+/u)) {
    const match = COMPARATOR.exec(comparator);
    if (match === null) return null;
    const operator = match[1] ?? '';
    // An upper bound says nothing about the lowest version.
    if (operator === '<' || operator === '<=') continue;
    const bound = { major: part(match[2]), minor: part(match[3]) };
    if (isLower(floor, bound)) floor = bound;
  }
  return floor;
}

/**
 * The lowest `major.minor` a dependency range allows: `0.186` for `^0.186.0`,
 * `~0.186.2` and `>=0.186.0 <0.190.0`, `0.160` for `^0.160.0 || ^0.186.0`,
 * `0.0` for `*` and for a range with only an upper bound. An `npm:` alias is
 * read through. Null when the range is not a version range (`latest`,
 * `workspace:*`, `catalog:`, a URL, a path).
 */
export function rangeFloor(range: string): VersionFloor | null {
  const alias = /^npm:(?:@[^/@]+\/)?[^@]+@(.*)$/u.exec(range.trim());
  const text = (alias?.[1] ?? range).trim();
  let lowest: VersionFloor | null = null;
  for (const alternative of text.split('||')) {
    const floor = alternativeFloor(alternative);
    if (floor === null) return null;
    if (lowest === null || isLower(floor, lowest)) lowest = floor;
  }
  return lowest;
}

interface Manifest {
  /** The package's own `version`, for a copy under `node_modules`. */
  readonly version: string | null;
  /** Every range a dependency field gives each package. */
  readonly ranges: ReadonlyMap<string, readonly string[]>;
}

/** The parts of a `package.json` the version lookup reads, or null when it is not valid JSON. */
const manifests = createFileCache((text): Manifest | null => {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    const ranges = new Map<string, string[]>();
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest[field];
      if (typeof deps !== 'object' || deps === null) continue;
      for (const [name, range] of Object.entries(deps)) {
        if (typeof range === 'string') ranges.set(name, [...(ranges.get(name) ?? []), range]);
      }
    }
    return { version: typeof manifest.version === 'string' ? manifest.version : null, ranges };
  } catch {
    return null;
  }
});

/** The directories from `start` up to `stop` (or the file system root), nearest first. */
function ancestors(start: string, stop: string | null): string[] {
  const dirs: string[] = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (dir === stop || path.dirname(dir) === dir) return dirs;
  }
}

/**
 * The version of `name` the project around `filename` uses, from its declared
 * range or, failing that, its installed copy (see the top of this file). Null
 * when neither can be read.
 */
export function projectVersion(filename: string, cwd: string, name: string): VersionFloor | null {
  const start = path.dirname(path.resolve(cwd, filename));
  const dirs = ancestors(start, findRepoRoot(start));

  for (const dir of dirs) {
    const ranges = manifests.get(path.join(dir, 'package.json'))?.ranges.get(name);
    if (ranges === undefined) continue;
    // A package listed twice (a dev range beside a wider peer range) is as old as its lowest range.
    let lowest: VersionFloor | null = null;
    for (const range of ranges) {
      const floor = rangeFloor(range);
      if (floor === null) {
        lowest = null;
        break;
      }
      if (lowest === null || isLower(floor, lowest)) lowest = floor;
    }
    if (lowest !== null) return lowest;
    // The nearest manifest that names the package decides; an unreadable range falls to the installed copy.
    break;
  }

  for (const dir of dirs) {
    const version = manifests.get(path.join(dir, 'node_modules', ...name.split('/'), 'package.json'))?.version;
    if (version == null) continue;
    return rangeFloor(version);
  }
  return null;
}

type RuleContext = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

/**
 * The three.js revision the project uses (`183` for npm `0.183.x`): `option`
 * when set, else the project's version of `three`. Null when unknown.
 */
export function threeRevision(context: RuleContext, option: number | undefined): number | null {
  if (option !== undefined) return option;
  const version = projectVersion(context.filename, context.cwd, 'three');
  // three.js publishes every release as `0.<revision>.<patch>`.
  return version === null || version.major !== 0 ? null : version.minor;
}

/**
 * The React Three Fiber major the project uses: `option` when set, else the
 * project's version of `@react-three/fiber`. Null when unknown.
 */
export function fiberMajor(context: RuleContext, option: number | undefined): number | null {
  if (option !== undefined) return option;
  return projectVersion(context.filename, context.cwd, '@react-three/fiber')?.major ?? null;
}

/** The `threeVersion` schema entry the version-gated rules share. */
export const threeVersionSchema = {
  type: 'integer',
  minimum: 1,
  description:
    'The three.js revision the project uses (`183` for r183, published as `0.183.x`). Overrides the version read from disk: the lowest version of the `three` range in the nearest `package.json` that declares it, else the installed `node_modules/three`. Unset by default; when no version can be read the rule reports nothing.',
} as const;
