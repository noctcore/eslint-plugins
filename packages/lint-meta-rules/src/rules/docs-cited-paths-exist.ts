import type { IMetaCtx, IMetaRule, IViolation } from '@noctcore/harness';

import { escapeRegExp, globFiles } from './shared';
import { markdownLines } from './markdown';

/** Options for {@link createDocsCitedPathsExistRule}. */
export interface DocsCitedPathsExistOptions {
  /** Globs of the documents to read. Default `['docs/**\/*.md']`. */
  readonly docGlobs?: readonly string[];
  /**
   * Top-level directories a citation can start from: a backticked path whose first
   * segment is one of these is judged. Default `['apps', 'packages', 'tools', 'docs', 'scripts', '.github']`.
   */
  readonly roots?: readonly string[];
  /**
   * The word of the inline marker that exempts a line (`<!-- history -->`, or
   * `{/* history *\/}` in MDX): the sentence is about a path that is gone on purpose.
   * Default `'history'`.
   */
  readonly historyMarker?: string;
  /** Document paths with any of these segments are skipped. Default `node_modules`, `.git`, `dist`, `.turbo`, `coverage`. */
  readonly skipDirs?: readonly string[];
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_ROOTS: readonly string[] = ['apps', 'packages', 'tools', 'docs', 'scripts', '.github'];
const DEFAULT_SKIP_DIRS: readonly string[] = ['node_modules', '.git', 'dist', '.turbo', 'coverage'];

const CODE_SPAN = /(`+)((?:(?!\1)[^`])+)\1/gu;
const PATH_CHARACTERS = /^[\w@.+/-]+$/u;
const LINE_SUFFIX = /:\d+(?:-\d+)?$/u;

export interface CitedPath {
  readonly line: number;
  /** The path as the lookup uses it: no line suffix, fragment or trailing slash. */
  readonly path: string;
  /** The text of the span, for the message. */
  readonly cited: string;
}

/** The citation a code span makes, or `null` when it is not a single concrete repo path. */
export function pathFromSpan(span: string, roots: readonly string[]): string | null {
  const token = span.trim().replace(/#.*$/u, '').replace(LINE_SUFFIX, '').replace(/\/+$/u, '');
  if (token === '' || token.includes('...') || !PATH_CHARACTERS.test(token)) return null;
  const [first, ...rest] = token.split('/');
  if (rest.length === 0 || !roots.includes(first ?? '')) return null;
  return token;
}

/** Every concrete repo path cited in the prose of a markdown source. */
export function citedPaths(source: string, roots: readonly string[], historyMarker: string): CitedPath[] {
  const marker = new RegExp(
    `<!--\\s*${escapeRegExp(historyMarker)}\\s*-->|\\{/\\*\\s*${escapeRegExp(historyMarker)}\\s*\\*/\\}`,
    'u',
  );
  const out: CitedPath[] = [];
  for (const { line, text, fence } of markdownLines(source)) {
    if (fence !== null || marker.test(text)) continue;
    for (const match of text.matchAll(CODE_SPAN)) {
      const cited = match[2] ?? '';
      const path = pathFromSpan(cited, roots);
      if (path !== null) out.push({ line, path, cited });
    }
  }
  return out;
}

/**
 * Whether git ignores a path (a build output or local state): absent by design.
 * A directory pattern such as `dist/` matches only a path written with the
 * trailing slash when nothing is on disk, so both spellings are asked. The path
 * is safe to put in a command: `pathFromSpan` admits only `[\w@.+/-]`, and the
 * `--` keeps a leading `-` from reading as a flag.
 */
function isGitIgnored(ctx: Pick<IMetaCtx, 'exec'>, path: string): boolean {
  return [path, `${path}/`].some((spelling) => ctx.exec(`git check-ignore -q -- ${spelling}`).code === 0);
}

/**
 * A repo path the docs cite still exists.
 *
 * `astro build` and link checkers read links, not prose: a path written as
 * `apps/api/src/auth/` in backticks reads as a citation and checks nothing, so
 * a moved folder leaves a dead pointer behind. This reads every single inline
 * code span on a prose line whose whole content is one path starting with a
 * configured top-level directory, and requires it to exist. A `:12` or `:12-20`
 * line suffix and a `#fragment` are dropped first.
 *
 * Skipped, and why each is safe: a span with a placeholder or glob (`<name>`,
 * `*`, `{a,b}`, `$VAR`, `...`) names a family of paths, not one; fenced blocks
 * show trees and commands, not citations; a path git ignores
 * (`git check-ignore`) is a build output or local state, absent in a fresh
 * checkout by design; a line carrying the history marker is about a path that
 * is gone on purpose. Point `docGlobs` at the pages that describe the tree as it
 * is today, not at dated records.
 */
export function createDocsCitedPathsExistRule(options: DocsCitedPathsExistOptions = {}): IMetaRule {
  const docGlobs = options.docGlobs ?? ['docs/**/*.md'];
  const roots = options.roots ?? DEFAULT_ROOTS;
  const historyMarker = options.historyMarker ?? 'history';
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;

  return {
    id: 'docs-cited-paths-exist',
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description: `Every backticked repo path (starting with ${roots.map((root) => `${root}/`).join(', ')}) in the configured docs exists, unless git ignores it (build output) or its line carries the <!-- ${historyMarker} --> marker.`,
    run(ctx) {
      const violations: IViolation[] = [];
      const ignored = new Map<string, boolean>();

      for (const file of globFiles((pattern) => ctx.glob(pattern), docGlobs, skipDirs)) {
        const source = ctx.read(file) ?? '';
        for (const { line, path, cited } of citedPaths(source, roots, historyMarker)) {
          if (ctx.exists(path)) continue;
          let skip = ignored.get(path);
          if (skip === undefined) {
            skip = isGitIgnored(ctx, path);
            ignored.set(path, skip);
          }
          if (skip) continue;
          violations.push({
            file,
            rule: 'docs-cited-paths-exist',
            line,
            message: `Line ${String(line)}: \`${cited}\` does not exist. Point it at the current path, or mark a deliberate mention of a removed path with <!-- ${historyMarker} --> on the same line.`,
          });
        }
      }
      return violations;
    },
  };
}
