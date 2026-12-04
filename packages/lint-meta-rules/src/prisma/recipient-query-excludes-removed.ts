import type { IMetaRule, IViolation } from '@noctcore/harness';
import type * as TypeScript from 'typescript';

import { matchesGlob } from '../rules/glob-match';
import { DEFAULT_SKIP_DIRS, globFiles, readSourceText } from '../rules/shared';

/** Options for {@link createRecipientQueryExcludesRemovedRule}. */
export interface RecipientQueryExcludesRemovedOptions {
  /** Rule id, for running more than one instance. Default `recipient-query-excludes-removed`. */
  readonly id?: string;
  /** Globs of the source to read (your repositories). Empty (the default) makes the rule inert. */
  readonly sourceGlobs?: readonly string[];
  /** Paths with any of these segments are skipped. Default `node_modules`, `.git`, `dist`, `.turbo`, `coverage`. */
  readonly skipDirs?: readonly string[];
  /** Files ending in any of these are skipped. Default `.spec.ts`, `.spec.tsx`, `.test.ts`, `.test.tsx`. */
  readonly excludeSuffixes?: readonly string[];
  /**
   * Name patterns of the methods that pick recipients (`list*Recipients`,
   * `listActiveUsers*`), read with the package's glob matcher. Empty (the
   * default) makes the rule inert.
   */
  readonly methodPatterns?: readonly string[];
  /**
   * Key -> source text of the value every recipient query's inline `where`
   * must hold (`{ deletedAt: 'null', membershipEndedAt: 'null' }`). Values are
   * compared with whitespace removed. Empty (the default) makes the rule inert.
   */
  readonly requiredFilters?: Readonly<Record<string, string>>;
  /** The query calls checked inside a recipient method, by method name. Default `['findMany']`. */
  readonly queryMethods?: readonly string[];
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const DEFAULT_ID = 'recipient-query-excludes-removed';
const DEFAULT_EXCLUDE_SUFFIXES = ['.spec.ts', '.spec.tsx', '.test.ts', '.test.tsx'];
const DEFAULT_QUERY_METHODS = ['findMany'];

type Ts = typeof TypeScript;

/** The TypeScript compiler, loaded only when the rule runs, or `null` when the optional peer is missing. */
async function loadTypeScript(): Promise<Ts | null> {
  try {
    const mod = (await import('typescript')) as Ts & { default?: Ts };
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

const squash = (text: string): string => text.replace(/\s+/gu, '');

/**
 * A method that picks who RECEIVES something (a digest, a notification fan-out)
 * filters out everyone who should not: a deleted user, a removed member, an
 * invitation nobody accepted.
 *
 * Name-driven: a method whose name matches `methodPatterns` is a recipient
 * query, and each of its `queryMethods` calls must carry every
 * `requiredFilters` entry in an inline `where` object literal. A `where` built
 * elsewhere and passed by name is refused rather than followed. A removed
 * member often keeps their account and a verified address, so without the
 * filter they keep receiving mail, and nothing fails.
 *
 * Reads source through the TypeScript parser, loaded only when the rule runs
 * (the optional peer `typescript`).
 */
export function createRecipientQueryExcludesRemovedRule(options: RecipientQueryExcludesRemovedOptions = {}): IMetaRule {
  const id = options.id ?? DEFAULT_ID;
  const sourceGlobs = options.sourceGlobs ?? [];
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;
  const excludeSuffixes = options.excludeSuffixes ?? DEFAULT_EXCLUDE_SUFFIXES;
  const methodPatterns = options.methodPatterns ?? [];
  const required = Object.entries(options.requiredFilters ?? {});
  const queryMethods = new Set(options.queryMethods ?? DEFAULT_QUERY_METHODS);
  const queryList = [...queryMethods].join(' or ');

  return {
    id,
    category: 'source-text',
    ciCritical: options.ciCritical ?? true,
    description:
      'A method whose name matches the configured recipient patterns filters out the configured inactive fields (deletedAt: null style) in an inline where on every query it runs.',
    async runAsync(ctx) {
      if (sourceGlobs.length === 0 || methodPatterns.length === 0 || required.length === 0) return [];
      const violations: IViolation[] = [];
      const files = globFiles((pattern) => ctx.glob(pattern), sourceGlobs, skipDirs).filter(
        (file) => !excludeSuffixes.some((suffix) => file.endsWith(suffix)),
      );
      if (files.length === 0) return violations;

      const ts = await loadTypeScript();
      if (ts === null) {
        return [
          {
            file: files[0] ?? '.',
            rule: id,
            message: `${id} reads source through the TypeScript parser, and the optional peer \`typescript\` could not be loaded. Install it next to @noctcore/lint-meta-rules.`,
          },
        ];
      }

      const isRecipientName = (name: string): boolean => methodPatterns.some((pattern) => matchesGlob(name, pattern));
      const nameText = (name: TypeScript.Node): string | null =>
        ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;

      /** The function body a recipient-named declaration owns, with its name. */
      const recipientBody = (node: TypeScript.Node): { name: string; body: TypeScript.Node } | null => {
        if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.body !== undefined && node.name !== undefined) {
          const name = nameText(node.name);
          return name !== null && isRecipientName(name) ? { name, body: node.body } : null;
        }
        if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && node.initializer !== undefined) {
          const init = node.initializer;
          if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) return null;
          const name = nameText(node.name);
          return name !== null && isRecipientName(name) ? { name, body: init.body } : null;
        }
        return null;
      };

      /** The `where` object literal of a query call's first argument, or `null`. */
      const inlineWhere = (call: TypeScript.CallExpression): TypeScript.ObjectLiteralExpression | null => {
        const [argument] = call.arguments;
        if (argument === undefined || !ts.isObjectLiteralExpression(argument)) return null;
        for (const property of argument.properties) {
          if (ts.isPropertyAssignment(property) && nameText(property.name) === 'where' && ts.isObjectLiteralExpression(property.initializer)) {
            return property.initializer;
          }
        }
        return null;
      };

      for (const file of files) {
        const text = readSourceText(ctx.read, file);
        if (text === null) continue;
        const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/u.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
        const lineOf = (node: TypeScript.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const report = (node: TypeScript.Node, message: string): void => {
          const line = lineOf(node);
          violations.push({ file, rule: id, line, message: `${file}:${String(line)} ${message}` });
        };

        const visit = (node: TypeScript.Node): void => {
          const found = recipientBody(node);
          if (found !== null) {
            const queries: TypeScript.CallExpression[] = [];
            const collect = (inner: TypeScript.Node): void => {
              if (
                ts.isCallExpression(inner) &&
                ts.isPropertyAccessExpression(inner.expression) &&
                queryMethods.has(inner.expression.name.text)
              ) {
                queries.push(inner);
              }
              ts.forEachChild(inner, collect);
            };
            collect(found.body);
            if (queries.length === 0) {
              report(node, `\`${found.name}\` is a recipient query with no ${queryList} to check. Query the recipients in it with an inline where.`);
            }
            for (const query of queries) {
              const where = inlineWhere(query);
              if (where === null) {
                report(
                  query,
                  `\`${found.name}\` picks recipients without an inline \`where\` object, so the filters it needs (${required.map(([key, value]) => `\`${key}: ${value}\``).join(', ')}) cannot be checked. Write them in the call.`,
                );
                continue;
              }
              // The last property that could set the key decides it: a later
              // spread or a repeated key overrides an earlier filter.
              const missing = required.filter(([key, value]) => {
                const last = [...where.properties].reverse().find(
                  (property) =>
                    ts.isSpreadAssignment(property) ||
                    (property.name !== undefined && nameText(property.name) === key),
                );
                return !(
                  last !== undefined &&
                  ts.isPropertyAssignment(last) &&
                  squash(last.initializer.getText(source)) === squash(value)
                );
              });
              if (missing.length > 0) {
                report(
                  query,
                  `\`${found.name}\` picks recipients without ${missing.map(([key, value]) => `\`${key}: ${value}\``).join(', ')} in its inline where, so someone who should not receive it (a deleted user, a removed member) still does.`,
                );
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
      }
      return violations;
    },
  };
}
