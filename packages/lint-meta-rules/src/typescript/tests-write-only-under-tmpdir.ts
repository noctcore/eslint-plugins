import type { IMetaRule, IViolation } from '@noctcore/harness';
import ts from 'typescript';

import { matchesAnyGlob } from '../rules/glob-match';
import { DEFAULT_SKIP_DIRS, globFiles, readSourceText } from '../rules/shared';
import { parseSource, unwrap } from './parse';

/** Options for {@link createTestsWriteOnlyUnderTmpdirRule}. */
export interface TestsWriteOnlyUnderTmpdirOptions {
  /** Globs of the test files to read. Default every `*.test.*` and `*.spec.*` JS and TS file. */
  readonly testGlobs?: readonly string[];
  /**
   * The `fs` and `fs/promises` functions that change the disk. Default `writeFile`, `appendFile`,
   * `mkdir`, `rm`, `rmdir`, `unlink`, `copyFile`, `cp`, `rename` and each `*Sync` form. Matched on a
   * name imported from `fs`, `node:fs`, `fs/promises`, `node:fs/promises` or `fs-extra`, or on a
   * member of such an import (`fs.writeFileSync`, `promises.rm`).
   */
  readonly writeFunctions?: readonly string[];
  /**
   * Project helpers that write their first argument (a `writeFixture(path, text)` of the test
   * support code), matched by name wherever they come from. Default `[]`.
   */
  readonly helperWriteFunctions?: readonly string[];
  /**
   * Functions whose result is the repository root or a folder inside it (`repoRoot()`,
   * `findWorkspaceRoot()`), so a path built from one counts as inside the tree. Default `[]`.
   */
  readonly repoRootHelpers?: readonly string[];
  /** Globs of test files that may write into the tree on purpose. Default `[]`. */
  readonly allowedFiles?: readonly string[];
  /**
   * Regular expressions (as strings) tested against the source text of the path argument. A match
   * is a deliberate write into the tree (a fixture copy). Default `[]`.
   */
  readonly allowedPaths?: readonly string[];
  /** Whether a violation fails CI. Default `true`. */
  readonly ciCritical?: boolean;
}

const RULE_ID = 'tests-write-only-under-tmpdir';

const DEFAULT_TEST_GLOBS: readonly string[] = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

const FS_BASES = ['writeFile', 'appendFile', 'mkdir', 'rm', 'rmdir', 'unlink', 'copyFile', 'cp', 'rename'];
const DEFAULT_WRITE_FUNCTIONS: readonly string[] = FS_BASES.flatMap((name) => [name, `${name}Sync`]);

const FS_MODULES: ReadonlySet<string> = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'fs-extra']);

/** Which argument positions of a call name the path it changes. Default: the first. */
const PATH_ARGS: Readonly<Record<string, readonly number[]>> = {
  copyFile: [1],
  copyFileSync: [1],
  cp: [1],
  cpSync: [1],
  rename: [0, 1],
  renameSync: [0, 1],
};

type Root = 'repo' | 'temp' | 'unknown';

/** What the file binds to the `fs` modules. */
interface FsBindings {
  /** Local name to the `fs` function it was imported as. */
  readonly functions: ReadonlyMap<string, string>;
  /** Local names of a whole `fs` module (`import fs`, `import * as fs`, `promises`). */
  readonly namespaces: ReadonlySet<string>;
}

function moduleText(node: ts.Node): string | null {
  return ts.isStringLiteralLike(node) ? node.text : null;
}

function collectBindings(sourceFile: ts.SourceFile): FsBindings {
  const functions = new Map<string, string>();
  const namespaces = new Set<string>();
  const bindNamed = (names: ts.NamedImports | ts.ObjectBindingPattern, isFs: boolean): void => {
    for (const element of names.elements) {
      const local = element.name;
      const imported = element.propertyName ?? element.name;
      if (!ts.isIdentifier(local) || !ts.isIdentifier(imported)) continue;
      if (isFs && imported.text === 'promises') namespaces.add(local.text);
      else if (isFs) functions.set(local.text, imported.text);
    }
  };
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = moduleText(statement.moduleSpecifier);
      const clause = statement.importClause;
      if (from === null || clause === undefined) continue;
      const isFs = FS_MODULES.has(from);
      if (isFs && clause.name !== undefined) namespaces.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (bindings === undefined) continue;
      if (ts.isNamespaceImport(bindings)) {
        if (isFs) namespaces.add(bindings.name.text);
      } else bindNamed(bindings, isFs);
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
      if (init === undefined || !ts.isCallExpression(init)) continue;
      const callee = init.expression;
      const from = ts.isIdentifier(callee) && callee.text === 'require' ? init.arguments[0] : undefined;
      const text = from === undefined ? null : moduleText(from);
      if (text === null || !FS_MODULES.has(text)) continue;
      if (ts.isIdentifier(declaration.name)) namespaces.add(declaration.name.text);
      else if (ts.isObjectBindingPattern(declaration.name)) bindNamed(declaration.name, true);
    }
  }
  return { functions, namespaces };
}

/** The `fs` function a call is, or null: a bare imported name, or a member of an `fs` import. */
function fsFunctionOf(call: ts.CallExpression, fsNames: FsBindings): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return fsNames.functions.get(callee.text) ?? null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const receiver = callee.expression;
  const viaNamespace = ts.isIdentifier(receiver) && fsNames.namespaces.has(receiver.text);
  // `fs.promises.rm`
  const viaPromises =
    ts.isPropertyAccessExpression(receiver) &&
    receiver.name.text === 'promises' &&
    ts.isIdentifier(receiver.expression) &&
    fsNames.namespaces.has(receiver.expression.text);
  return viaNamespace || viaPromises ? callee.name.text : null;
}

const PATH_BUILDERS: ReadonlySet<string> = new Set(['join', 'resolve', 'normalize']);
const TEMP_MAKERS: ReadonlySet<string> = new Set(['mkdtemp', 'mkdtempSync']);

/**
 * Which tree a path expression starts in: `repo` when it is visibly `process.cwd()`,
 * `import.meta.dirname`, `__dirname` or a configured repo-root helper, `temp` when it
 * comes from `tmpdir()` or `mkdtemp`, and `unknown` for everything else (a parameter,
 * a property, a relative literal, a `let`).
 */
class RootReader {
  private readonly consts = new Map<string, ts.Expression[]>();

  constructor(
    sourceFile: ts.SourceFile,
    private readonly repoHelpers: ReadonlySet<string>,
  ) {
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        this.consts.set(node.name.text, [...(this.consts.get(node.name.text) ?? []), node.initializer]);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  read(expression: ts.Expression, seen: ReadonlySet<string> = new Set()): Root {
    const node = unwrap(expression);
    if (ts.isAwaitExpression(node)) return this.read(node.expression, seen);
    if (ts.isIdentifier(node)) return this.readIdentifier(node.text, seen);
    if (ts.isTemplateExpression(node)) {
      const first = node.templateSpans[0];
      return node.head.text === '' && first !== undefined ? this.read(first.expression, seen) : 'unknown';
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return this.read(node.left, seen);
    }
    if (ts.isNewExpression(node)) {
      // `new URL('./x', import.meta.url)`: the base decides.
      const base = node.arguments?.[1];
      return base === undefined ? 'unknown' : this.read(base, seen);
    }
    if (ts.isPropertyAccessExpression(node)) return this.readProperty(node);
    if (ts.isCallExpression(node)) return this.readCall(node, seen);
    return 'unknown';
  }

  private readIdentifier(name: string, seen: ReadonlySet<string>): Root {
    if (name === '__dirname' || name === '__filename') return 'repo';
    if (this.repoHelpers.has(name)) return 'repo';
    if (seen.has(name)) return 'unknown';
    const roots = (this.consts.get(name) ?? []).map((init) => this.read(init, new Set([...seen, name])));
    const first = roots[0];
    return first !== undefined && roots.every((root) => root === first) ? first : 'unknown';
  }

  private readProperty(node: ts.PropertyAccessExpression): Root {
    const text = node.getText();
    if (/^import\.meta\.(?:dirname|dir|filename|url|path)$/u.test(text)) return 'repo';
    if (/^process\.env\.(?:TMPDIR|TEMP|TMP)$/u.test(text)) return 'temp';
    return 'unknown';
  }

  private readCall(node: ts.CallExpression, seen: ReadonlySet<string>): Root {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (name === null) return 'unknown';
    if (this.repoHelpers.has(name)) return 'repo';
    if (name === 'tmpdir' || TEMP_MAKERS.has(name)) return 'temp';
    if (name === 'cwd' && ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'process') return 'repo';
    if (name === 'dirname' || name === 'fileURLToPath' || name === 'realpathSync' || name === 'realpath') {
      const [first] = node.arguments;
      return first === undefined ? 'unknown' : this.read(first, seen);
    }
    if (PATH_BUILDERS.has(name)) {
      // `resolve` lets the last absolute segment win, `join` starts from the first.
      const args = name === 'resolve' ? [...node.arguments].reverse() : [...node.arguments];
      for (const argument of args) {
        const root = this.read(argument, seen);
        if (root !== 'unknown') return root;
      }
    }
    return 'unknown';
  }
}

function describeRepoRoot(text: string): string {
  const match = /process\.cwd\(\)|import\.meta\.\w+|__dirname|__filename/u.exec(text);
  return match?.[0] ?? 'the repository root';
}

/**
 * A test writes, removes or creates files under the temp directory only. A test
 * that writes into the tree can leave state behind, and one that regenerates a
 * file in the live tree passes only because the tree was already right.
 *
 * Reports a call to an `fs` write function (and the configured helpers) whose path
 * visibly starts at `process.cwd()`, `import.meta.dirname`, `__dirname` or a
 * configured repo-root helper. A path through `os.tmpdir()` or `mkdtemp` is fine,
 * and anything the rule cannot resolve (a parameter, a `let`, a property, a
 * relative literal) is left alone: a missed write is cheaper than a wrong report.
 */
export function createTestsWriteOnlyUnderTmpdirRule(options: TestsWriteOnlyUnderTmpdirOptions = {}): IMetaRule {
  const writeFunctions = new Set(options.writeFunctions ?? DEFAULT_WRITE_FUNCTIONS);
  const helpers = new Set(options.helperWriteFunctions ?? []);
  const repoHelpers = new Set(options.repoRootHelpers ?? []);
  const allowedFiles = options.allowedFiles ?? [];
  const allowedPaths = (options.allowedPaths ?? []).map((pattern) => new RegExp(pattern, 'u'));

  return {
    id: RULE_ID,
    category: 'testing',
    ciCritical: options.ciCritical ?? true,
    description:
      'Tests write, remove and create files only under the temp directory: a path rooted at process.cwd(), import.meta.dirname or the repo root leaves state in the tree.',
    run(ctx) {
      const violations: IViolation[] = [];
      for (const file of globFiles((p) => ctx.glob(p), options.testGlobs ?? DEFAULT_TEST_GLOBS, DEFAULT_SKIP_DIRS)) {
        if (matchesAnyGlob(file, allowedFiles)) continue;
        const source = readSourceText((rel) => ctx.read(rel), file);
        if (source === null) continue;
        const sourceFile = parseSource(file, source);
        const bindings = collectBindings(sourceFile);
        const roots = new RootReader(sourceFile, repoHelpers);
        const visit = (node: ts.Node): void => {
          if (ts.isCallExpression(node)) {
            const fsName = fsFunctionOf(node, bindings);
            const helperName =
              ts.isIdentifier(node.expression) && helpers.has(node.expression.text) ? node.expression.text : null;
            const name = fsName !== null && writeFunctions.has(fsName) ? fsName : helperName;
            if (name !== null) {
              for (const position of PATH_ARGS[name] ?? [0]) {
                const argument = node.arguments[position];
                if (argument === undefined || roots.read(argument) !== 'repo') continue;
                const text = argument.getText(sourceFile);
                if (allowedPaths.some((pattern) => pattern.test(text))) continue;
                const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
                violations.push({
                  file,
                  rule: RULE_ID,
                  line,
                  message: `line ${String(line)}: \`${name}\` changes a path rooted at ${describeRepoRoot(text)}, inside the working tree. Write under a directory made with mkdtempSync(join(tmpdir(), '...')) and remove it afterwards.`,
                });
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sourceFile);
      }
      return violations;
    },
  };
}
