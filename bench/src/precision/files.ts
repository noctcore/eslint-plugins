/** Which files of a project are linted, and what kind of code a path holds. */
import { isContainedPath } from '../tar';
import type { PrecisionProject } from './manifest';

/** Larger sources are bundles, data or generated code. */
export const MAX_SOURCE_BYTES = 1_000_000;

const SOURCE = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu;
const DECLARATION = /\.d\.(?:[cm]?ts|[^/.]+\.ts)$/iu;
const MINIFIED = /[.-]min\.[^/]+$/iu;
const GENERATED = /\.(?:gen|generated)\.[^/]+$/iu;
/** Folders that hold installed, built or generated code, at any depth. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['node_modules', 'dist', 'build', 'vendor', 'generated', '__generated__']);

/** Why a source file under a project's paths is not linted. */
export type SkipReason = 'excluded' | 'declaration' | 'minified' | 'built-or-vendored' | 'too-large' | 'link' | 'unsafe-name' | 'case-collision';

/** Everything the choice depends on besides the project, so a cache made under another version is fetched again. */
export const SELECTION_RULES = [SOURCE.source, DECLARATION.source, MINIFIED.source, GENERATED.source, [...SKIPPED_FOLDERS].join(), MAX_SOURCE_BYTES, 'v1'].join('|');

/**
 * Whether a repository path may be written to disk. Brackets, parentheses,
 * spaces and `@` are ordinary (Next.js routes use them) and the path never
 * enters a URL; what is refused is anything that climbs, and the characters
 * Windows or a terminal reads as something else.
 */
export function isWritablePath(path: string): boolean {
  return path.length <= 400 && isContainedPath(path) && !/[\u0000-\u001f\u007f\\:*?"<>|]/u.test(path);
}

function isUnder(path: string, folder: string): boolean {
  return folder === '.' || path === folder || path.startsWith(`${folder}/`);
}

export type Selection = 'source' | 'manifest' | SkipReason | null;

/**
 * What to do with one archive entry: lint it, skip it for a reason that is
 * counted, or ignore it (null: not a source file, or outside the project's
 * paths). A `package.json` in or above a linted folder is kept beside the
 * sources, because rules look up from the linted file for one.
 */
export function selectFile(project: Pick<PrecisionProject, 'paths' | 'exclude'>, path: string, size: number, isLink: boolean): Selection {
  const folders = path.split('/').slice(0, -1);
  const inScope = project.paths.some((folder) => isUnder(path, folder));
  const skippedFolder = folders.some((folder) => SKIPPED_FOLDERS.has(folder));
  if (path === 'package.json' || path.endsWith('/package.json')) {
    const above = project.paths.some((folder) => isUnder(folder, folders.join('/')) || folders.length === 0);
    return !isLink && !skippedFolder && (inScope || above) && size <= MAX_SOURCE_BYTES && isWritablePath(path) ? 'manifest' : null;
  }
  if (!inScope || !SOURCE.test(path)) return null;
  if (isLink) return 'link';
  if (project.exclude.some((excluded) => isUnder(path, excluded))) return 'excluded';
  if (skippedFolder || GENERATED.test(path)) return 'built-or-vendored';
  if (DECLARATION.test(path)) return 'declaration';
  if (MINIFIED.test(path)) return 'minified';
  if (size > MAX_SOURCE_BYTES) return 'too-large';
  return isWritablePath(path) ? 'source' : 'unsafe-name';
}

const SUPPORT_FOLDER =
  /^(?:__(?:tests?|mocks|fixtures|testfixtures)__|tests?|specs?|e2e|cypress|playwright|mocks?|fixtures?|testing|test-?(?:utils?|helpers?|setup|data)|\.?storybook|stories|scripts?|tools?|tooling|benchmarks?|examples?|\.github)$/iu;
const SUPPORT_FILE = /(?:[.-](?:tests?|spec)|\.(?:e2e|cy|stories|story|mock|bench))\.[cm]?[jt]sx?$/iu;
/** A tool's own configuration (`vite.config.ts`, `.eslintrc.js`). `auth.config.ts` is an application module and stays production. */
const TOOL_CONFIG =
  /(?:^|\/)(?:(?:gulpfile|gruntfile|\.[^/]+rc)|(?:babel|commitlint|contentlayer|cypress|drizzle|electron-builder|electron\.vite|esbuild|eslint|forge|graphql-codegen|i18next-parser|jest|knip|lint-staged|metro|next|next-sitemap|playwright|postcss|prettier|prisma|rolldown|rollup|size-limit|stylelint|tailwind|tsdown|tsup|turbo|vite|vitest|webpack)(?:[.-][\w-]+)*\.(?:config|setup)(?:[.-][\w-]+)*)\.[cm]?[jt]sx?$/iu;

/** Production code, or the tests, scripts, stories and tool configuration around it. Computed from the path, never stored. */
export type PathClass = 'production' | 'support';

export function pathClass(path: string): PathClass {
  const folders = path.split('/').slice(0, -1);
  return SUPPORT_FILE.test(path) || TOOL_CONFIG.test(path) || folders.some((folder) => SUPPORT_FOLDER.test(folder)) ? 'support' : 'production';
}

/** Splits like ESLint does, so `lines[line - 1]` is the reported line. */
export function sourceLines(source: string): string[] {
  return source.split(/\r\n|[\r\n\u2028\u2029]/u);
}
