import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { IMetaCtx, IMetaRule, IViolation } from '@noctcore/harness';

import { DEFAULT_SKIP_DIRS, globFiles } from '../rules/shared';

/** Options for {@link createCommentRuleIdExistsRule}. */
export interface CommentRuleIdExistsOptions {
  /** Rule id, for running more than one instance. Default `comment-rule-id-exists`. */
  readonly id?: string;
  /**
   * Globs of the flat config files to LOAD (they are imported, so they run), for
   * example `['eslint.config.mjs', 'packages/*\/eslint.config.mjs']`. Every plugin
   * a loaded config registers, with the rules it carries, is a known plugin.
   * Relative to the repo; an absolute pattern or a `..` segment throws when the rule is
   * created; at run time a match is imported only when its real path (symlinks resolved) is
   * inside the repo root, and a path under a `skipDirs` segment is never imported. Default `[]`.
   */
  readonly configGlobs?: readonly string[];
  /**
   * Plugins named by hand: prefix to the rule names it has, added to what the
   * loaded configs register. Use it when no config can be imported in the run.
   * Default `{}`. With no `configGlobs` and no `plugins` the rule is inert.
   */
  readonly plugins?: Readonly<Record<string, readonly string[]>>;
  /**
   * Globs of the source files whose comments are read. A match whose real path (symlinks resolved)
   * is outside the repo root is skipped, never read. Default: every JS and TS file.
   */
  readonly sourceGlobs?: readonly string[];
  /** Source paths with any of these segments are skipped. Default `node_modules`, `.git`, `dist`, `.turbo`, `coverage`. */
  readonly skipDirs?: readonly string[];
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_SOURCE_GLOBS: readonly string[] = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map(
  (extension) => `**/*.${extension}`,
);

/** A backticked token of two or more slash-separated words: a scoped plugin prefix (`@scope/name/rule`) has three. */
const CITATION = /`(@?[a-z][\w.-]*(?:\/[a-z][\w.-]*)+)`(?![/\w]|\.\w)/gu;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/u;

interface FlatConfigEntry {
  readonly plugins?: Record<string, { readonly rules?: Record<string, unknown> } | undefined>;
}

function flatten(value: unknown): FlatConfigEntry[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  return typeof value === 'object' && value !== null ? [value as FlatConfigEntry] : [];
}

/** Plugin prefix to the rule names it registers, across every config loaded; or the violation that stopped the load. */
async function loadPluginRules(
  ctx: IMetaCtx,
  id: string,
  configGlobs: readonly string[],
  skipDirs: readonly string[],
  base: string | null,
  into: Map<string, Set<string>>,
): Promise<IViolation | null> {
  for (const file of globFiles((pattern) => ctx.glob(pattern), configGlobs, skipDirs)) {
    if (!isInsideRoot(base, ctx.root, file)) continue;
    let loaded: unknown;
    try {
      const module = (await import(pathToFileURL(`${ctx.root}/${file}`).href)) as { default?: unknown };
      loaded = module.default;
    } catch (error) {
      return {
        file,
        rule: id,
        message: `Could not load the ESLint config, so no rule id in a comment could be checked (build anything the config imports first): ${String(error)}`,
      };
    }
    for (const entry of flatten(loaded)) {
      for (const [prefix, plugin] of Object.entries(entry.plugins ?? {})) {
        const names = into.get(prefix) ?? new Set<string>();
        for (const name of Object.keys(plugin?.rules ?? {})) names.add(name);
        into.set(prefix, names);
      }
    }
  }
  return null;
}

/**
 * Whether `file` (repo-relative, as a glob returned it) resolves, symlinks and `..` included,
 * to a path inside the real repo root. The guard that matters: a pattern can name a path
 * outside the repo without a `..` segment of its own (`{..,x}/dir/file`), and a symlinked
 * directory can point out of it.
 */
function isInsideRoot(base: string | null, root: string, file: string): boolean {
  if (base === null) return false;
  try {
    const rel = path.relative(base, realpathSync(path.resolve(root, file)));
    // `path.relative` compares case-insensitively on win32, as the filesystem does.
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

/** The real path of the repo root, once per run; `null` when it cannot be resolved. */
function realRoot(root: string): string | null {
  try {
    return realpathSync(root);
  } catch {
    return null;
  }
}

/** An absolute pattern, or one with a `..` segment, reaches outside the repo root. */
function isEscapingGlob(glob: string): boolean {
  return /^(?:[/\\]|[A-Za-z]:)/u.test(glob) || glob.split(/[/\\]/u).includes('..');
}

/**
 * The registered plugin a token's longest prefix names, and the rule name after it, or `null`
 * when no prefix is registered (a path) or the rest holds a slash (not a rule name).
 */
function resolveCitation(token: string, plugins: ReadonlyMap<string, Set<string>>): { prefix: string; name: string; known: Set<string> } | null {
  for (let slash = token.lastIndexOf('/'); slash > 0; slash = token.lastIndexOf('/', slash - 1)) {
    const prefix = token.slice(0, slash);
    const known = plugins.get(prefix);
    if (known === undefined) continue;
    const name = token.slice(slash + 1);
    // A rule name has no `.` or `/`: `vitest/config.ts` is a file, not a rule.
    return name.includes('/') || name.includes('.') ? null : { prefix, name, known };
  }
  return null;
}

/**
 * A lint rule a comment names exists.
 *
 * A comment that names the lint rule enforcing an invariant is a claim about the
 * lint config, and it outlives the rule: a comment can name a rule that moved to
 * another plugin, or promise one that was never written, and nothing reads it.
 * This reads every backticked `plugin/rule-name` on a comment line of the scanned
 * source and requires the rule to exist in the plugin the prefix names.
 *
 * Only a prefix that IS a registered plugin is judged (the longest registered prefix wins, so `@scope/plugin/rule` is judged against the `@scope/plugin` plugin): `apps/web` or `docs/rules`
 * are paths, not rule ids, and a name with a `.` (`vitest/config.ts`) is a file. Known limit: a module
 * path that looks like a rule id under a registered prefix (`react/jsx-runtime` with a `react`
 * plugin) cannot be told apart and is judged as a rule. A rule that exists but is switched off is still a rule
 * that exists; whether it is on is another check's business.
 *
 * Lives on the `resolved-config` entry because it asks the project's own config
 * which plugins exist, by importing it (async, `runAsync`). The harness context
 * carries no resolved config and a resolved config lists only enabled rules, not
 * every rule a plugin has, so the plugin objects are read from the config file.
 */
export function createCommentRuleIdExistsRule(options: CommentRuleIdExistsOptions = {}): IMetaRule {
  const id = options.id ?? 'comment-rule-id-exists';
  const configGlobs = options.configGlobs ?? [];
  const sourceGlobs = options.sourceGlobs ?? DEFAULT_SOURCE_GLOBS;
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;
  const declared = Object.entries(options.plugins ?? {});
  for (const glob of [...configGlobs, ...sourceGlobs]) {
    if (isEscapingGlob(glob)) {
      throw new Error(`comment-rule-id-exists: glob ${JSON.stringify(glob)} must be relative to the repo and must not contain a ".." segment (a match is also dropped at run time unless its real path is inside the repo)`);
    }
  }

  return {
    id,
    category: 'config',
    ciCritical: options.ciCritical ?? true,
    description:
      'Every backticked `plugin/rule-name` on a comment line of the scanned source, where `plugin` is a registered ESLint plugin, names a rule that plugin has.',
    async runAsync(ctx) {
      if (configGlobs.length === 0 && declared.length === 0) return [];

      const base = realRoot(ctx.root);
      const plugins = new Map<string, Set<string>>();
      for (const [prefix, names] of declared) plugins.set(prefix, new Set(names));
      const failure = await loadPluginRules(ctx, id, configGlobs, skipDirs, base, plugins);
      if (failure !== null) return [failure];
      if (plugins.size === 0) {
        return [
          {
            file: configGlobs.join(', '),
            rule: id,
            message: `No plugin is registered by the configs \`${configGlobs.join(', ')}\` or the \`plugins\` option, so no rule id in a comment was checked.`,
          },
        ];
      }

      const violations: IViolation[] = [];
      for (const file of globFiles((pattern) => ctx.glob(pattern), sourceGlobs, skipDirs)) {
        if (!isInsideRoot(base, ctx.root, file)) continue;
        const source = ctx.read(file);
        if (source === null || !source.includes('`')) continue;
        source.split('\n').forEach((text, index) => {
          if (!COMMENT_LINE.test(text)) return;
          for (const match of text.matchAll(CITATION)) {
            const cited = resolveCitation(match[1] ?? '', plugins);
            if (cited !== null && !cited.known.has(cited.name)) {
              const { prefix, name } = cited;
              violations.push({
                file,
                rule: id,
                line: index + 1,
                message: `Line ${String(index + 1)}: the comment names the lint rule \`${prefix}/${name}\`, which \`${prefix}\` does not have. The rule was renamed, moved or never written: name the one that enforces this, or drop the claim.`,
              });
            }
          }
        });
      }
      return violations;
    },
  };
}
