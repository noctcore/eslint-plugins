import path from 'node:path';

import { createFileCache, findRepoRoot, type TSESLint } from '@noctcore/eslint-utils';

/*
 * Some defects exist only from a certain three.js release on: an API that is
 * fine on r170 prints a deprecation warning on r183. The rules for those read
 * the version the project uses, in this order:
 *
 * 1. the rule's own option (`threeVersion`, `fiberVersion`), when set;
 * 2. the range the project declares: the nearest `package.json` that lists the
 *    package in any dependency field;
 * 3. the installed copy: the nearest `node_modules/<package>/package.json`,
 *    when the declared range does not settle the question.
 *
 * The walk for 2 and 3 goes from the linted file's directory up to the
 * workspace root (a lockfile or `.git`). Without a workspace root it stops at
 * the first directory that has a `package.json`, so a stray manifest or
 * `node_modules` higher up the disk is never read; with no `package.json`
 * above the file either, nothing is read and the version is unknown.
 *
 * A range covers several versions, and which end counts depends on the
 * question. "Is the project at or above N?" (three.js: report from the release
 * that deprecated an API) takes the lowest version the range allows, so a
 * library that still supports an older release is not told to drop an API that
 * release needs. "Is the project below N?" (React Three Fiber: report up to
 * the major that changed a default) needs the whole range below N; a range
 * that is open upwards (`>=9`, `*`) falls to the installed copy.
 *
 * When nothing gives an answer, a gated rule reports nothing.
 */

/** The `major.minor` a version or the low end of a range starts at. */
export interface VersionFloor {
  readonly major: number;
  readonly minor: number;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

const COMPARATOR = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:[-+][0-9A-Za-z.+-]*)?$/u;

/** `1.2`, `x` or nothing as a number: a wildcard or a missing part is the lowest it can stand for. */
function part(text: string | undefined): number {
  return text === undefined || !/^\d+$/u.test(text) ? 0 : Number(text);
}

function isLower(a: VersionFloor, b: VersionFloor): boolean {
  return a.major < b.major || (a.major === b.major && a.minor < b.minor);
}

/** A range with its `npm:` alias read through, split into its `||` alternatives. */
function alternatives(range: string): string[] {
  const alias = /^npm:(?:@[^/@]+\/)?[^@]+@(.*)$/u.exec(range.trim());
  return (alias?.[1] ?? range).trim().split('||');
}

/** One alternative with the space after an operator removed (`>= 1.2` reads as `>=1.2`). */
function comparators(alternative: string): string[] {
  const text = alternative.replace(/(\^|~|>=|<=|>|<|=)\s+/gu, '$1').trim();
  return text === '' ? [] : text.split(/\s+/u);
}

/** The lowest version one `||` alternative allows, or null when it cannot be read. */
function alternativeFloor(alternative: string): VersionFloor | null {
  // `1.2.3 - 2.0.0` starts at its left side.
  const text = alternative.replace(/\s+-\s+.*$/u, '');
  let floor: VersionFloor = { major: 0, minor: 0 };
  for (const comparator of comparators(text)) {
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
  let lowest: VersionFloor | null = null;
  for (const alternative of alternatives(range)) {
    const floor = alternativeFloor(alternative);
    if (floor === null) return null;
    if (lowest === null || isLower(floor, lowest)) lowest = floor;
  }
  return lowest;
}

/** True when a comparator alone keeps every version below `major`.0.0; null when it cannot be read. */
function comparatorBelow(comparator: string, major: number): boolean | null {
  const match = COMPARATOR.exec(comparator);
  if (match === null) return null;
  const operator = match[1] ?? '';
  if (operator === '>=' || operator === '>') return false;
  const top = match[2];
  // `*` and `x` allow every major.
  if (top === undefined || !/^\d+$/u.test(top)) return false;
  // `<10` and `<10.0.0` end right below 10; `<10.1` and `<=10` do not.
  if (operator === '<' && Number(top) === major) return part(match[3]) === 0 && part(match[4]) === 0;
  // `^9.8`, `~9.8`, `9.8.2`, `9.x`, `<=9.9` and `<9` all stay within their major.
  return Number(top) < major;
}

/**
 * True when every version a dependency range allows is below `major`.0.0
 * (`^9.8.2`, `~9.8`, `9.x`, `>=8 <10`, `^8 || ^9` for 10). False when it
 * allows that major or anything above (`>=9`, `*`, `^10.0.0-alpha.6`,
 * `^9 || ^10`). Null when the range is not a version range.
 */
export function rangeBelowMajor(range: string, major: number): boolean | null {
  for (const alternative of alternatives(range)) {
    // `8.0.0 - 9.9.9` ends at its right side, inclusive.
    const hyphen = /^(.*?)\s+-\s+(.*)$/u.exec(alternative.trim());
    const parts = hyphen === null ? comparators(alternative) : [`<=${(hyphen[2] ?? '').trim()}`];
    let below = false;
    for (const comparator of parts) {
      const verdict = comparatorBelow(comparator, major);
      if (verdict === null) return null;
      // Comparators in one alternative all apply, so one upper bound is enough.
      if (verdict) below = true;
    }
    if (!below) return false;
  }
  return true;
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

/**
 * The directories the lookup reads, nearest first: from the linted file's
 * directory up to the workspace root, or, without one, up to the first
 * directory that has a `package.json`. With neither anywhere above the file
 * there is nothing to anchor the lookup on, and no directory is read.
 */
function lookupDirs(filename: string, cwd: string): string[] {
  const start = path.dirname(path.resolve(cwd, filename));
  const root = findRepoRoot(start);
  const dirs: string[] = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (root === null ? manifests.get(path.join(dir, 'package.json')) !== undefined : dir === root) return dirs;
    if (path.dirname(dir) === dir) return root === null ? [] : dirs;
  }
}

/** The ranges the nearest `package.json` that names `name` gives it, or null when none names it. */
function declaredRanges(dirs: readonly string[], name: string): readonly string[] | null {
  for (const dir of dirs) {
    const ranges = manifests.get(path.join(dir, 'package.json'))?.ranges.get(name);
    if (ranges !== undefined) return ranges;
  }
  return null;
}

/** The version of the nearest installed copy of `name`, or null. */
function installedVersion(dirs: readonly string[], name: string): VersionFloor | null {
  for (const dir of dirs) {
    const version = manifests.get(path.join(dir, 'node_modules', ...name.split('/'), 'package.json'))?.version;
    if (version != null) return rangeFloor(version);
  }
  return null;
}

/**
 * The lowest version of `name` the project around `filename` may run: the low
 * end of its declared range (of the lowest one, when a dev range sits beside a
 * wider peer range), or its installed copy when the range is not a version
 * range. Null when neither can be read.
 */
export function projectVersion(filename: string, cwd: string, name: string): VersionFloor | null {
  const dirs = lookupDirs(filename, cwd);
  let lowest: VersionFloor | null = null;
  for (const range of declaredRanges(dirs, name) ?? []) {
    const floor = rangeFloor(range);
    if (floor === null) return installedVersion(dirs, name);
    if (lowest === null || isLower(floor, lowest)) lowest = floor;
  }
  return lowest ?? installedVersion(dirs, name);
}

/**
 * True when the project around `filename` is known to run `name` below
 * `major`: every declared range ends below it, or, when a range is open
 * upwards or is not a version range, the installed copy is below it. False
 * when it is not, and when nothing can be read.
 */
export function projectBelowMajor(filename: string, cwd: string, name: string, major: number): boolean {
  const dirs = lookupDirs(filename, cwd);
  const ranges = declaredRanges(dirs, name);
  if (ranges !== null && ranges.every((range) => rangeBelowMajor(range, major) === true)) return true;
  const installed = installedVersion(dirs, name);
  return installed !== null && installed.major < major;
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
 * True when the project is known to run React Three Fiber below `major`:
 * `option` when set, else the project's `@react-three/fiber` (see
 * `projectBelowMajor`). False when unknown.
 */
export function fiberBelow(context: RuleContext, option: number | undefined, major: number): boolean {
  if (option !== undefined) return option < major;
  return projectBelowMajor(context.filename, context.cwd, '@react-three/fiber', major);
}

/** The `threeVersion` schema entry the version-gated rules share. */
export const threeVersionSchema = {
  type: 'integer',
  minimum: 1,
  description:
    'The three.js revision the project uses (`183` for r183, published as `0.183.x`). Overrides the version read from disk: the lowest version of the `three` range in the nearest `package.json` that declares it, else the installed `node_modules/three`, looked up from the directory of the linted file to the workspace root. Unset by default; when no version can be read the rule reports nothing.',
} as const;
