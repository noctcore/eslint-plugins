import type { IMetaRule, IViolation } from '@noctcore/harness';
import ts from 'typescript';

import { matchesAnyGlob } from '../rules/glob-match';
import { DEFAULT_SKIP_DIRS, globFiles, readSourceText } from '../rules/shared';
import { collectModuleBindings, lookupBinding, parseSource, unwrap } from './parse';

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

/** What the file binds to the `fs` modules and to `process`. */
interface FileBindings {
  /** Local name to the `fs` function it was imported as. */
  readonly functions: ReadonlyMap<string, string>;
  /** Local names of a whole `fs` module (`import fs`, `import * as fs`, `promises`). */
  readonly namespaces: ReadonlySet<string>;
  /** Local names that are `process.cwd` imported from `process`. */
  readonly cwdNames: ReadonlySet<string>;
  /** The imports and requires that made the `fs` names, to tell them from a local of the same name. */
  readonly declarations: ReadonlySet<ts.Node>;
  /** Local names that hold the whole `process` module. */
  readonly processNames: ReadonlySet<string>;
}

const PROCESS_MODULES: ReadonlySet<string> = new Set(['process', 'node:process']);

function collectBindings(sourceFile: ts.SourceFile): FileBindings {
  const fsBindings = collectModuleBindings(sourceFile, (name) => FS_MODULES.has(name));
  const functions = new Map<string, string>();
  const namespaces = new Set(fsBindings.namespaces);
  for (const [local, imported] of fsBindings.functions) {
    if (imported === 'promises') namespaces.add(local);
    else functions.set(local, imported);
  }
  const processBindings = collectModuleBindings(sourceFile, (name) => PROCESS_MODULES.has(name));
  const cwdNames = new Set<string>();
  for (const [local, imported] of processBindings.functions) if (imported === 'cwd') cwdNames.add(local);
  return { functions, namespaces, declarations: fsBindings.declarations, cwdNames, processNames: new Set(['process', ...processBindings.namespaces]) };
}

/** The `fs` function a call is, or null: a bare imported name, or a member of an `fs` import. */
function fsFunctionOf(call: ts.CallExpression, bindings: FileBindings): string | null {
  const isFs = (identifier: ts.Identifier): boolean => {
    const node = lookupBinding(identifier)?.node;
    return node !== undefined && bindings.declarations.has(node);
  };
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return isFs(callee) ? (bindings.functions.get(callee.text) ?? null) : null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const receiver = callee.expression;
  const viaNamespace = ts.isIdentifier(receiver) && bindings.namespaces.has(receiver.text) && isFs(receiver);
  // `fs.promises.rm`
  const viaPromises =
    ts.isPropertyAccessExpression(receiver) &&
    receiver.name.text === 'promises' &&
    ts.isIdentifier(receiver.expression) &&
    bindings.namespaces.has(receiver.expression.text) &&
    isFs(receiver.expression);
  return viaNamespace || viaPromises ? callee.name.text : null;
}

const PATH_BUILDERS: ReadonlySet<string> = new Set(['join', 'resolve', 'normalize']);
const TEMP_MAKERS: ReadonlySet<string> = new Set(['mkdtemp', 'mkdtempSync']);

/**
 * Which tree a path expression starts in: `repo` when it is visibly `process.cwd()`,
 * `import.meta.dirname`, `__dirname` or a configured repo-root helper, `temp` when it
 * comes from `tmpdir()` or a `mkdtemp` under it, and `unknown` for everything else (a
 * parameter, a property, a relative literal, a `let`).
 *
 * An identifier is resolved through the binding visible where it is used, and each
 * `const` is read once, so a file with many tests that reuse the same names is read in
 * linear time.
 */
class RootReader {
  private readonly memo = new Map<ts.Node, Root>();
  private readonly active = new Set<ts.Node>();

  constructor(
    private readonly repoHelpers: ReadonlySet<string>,
    private readonly bindings: FileBindings,
    /** `process.chdir` is called in the file, so what `process.cwd()` names changes at run time. */
    private readonly cwdMoves: boolean,
  ) {}

  read(expression: ts.Expression): Root {
    const node = unwrap(expression);
    if (ts.isAwaitExpression(node)) return this.read(node.expression);
    if (ts.isIdentifier(node)) return this.readIdentifier(node);
    if (ts.isTemplateExpression(node)) {
      const first = node.templateSpans[0];
      return node.head.text === '' && first !== undefined ? this.read(first.expression) : 'unknown';
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return this.read(node.left);
    }
    if (ts.isNewExpression(node)) {
      // `new URL('./x', import.meta.url)`: the base decides.
      const base = node.arguments?.[1];
      return base === undefined ? 'unknown' : this.read(base);
    }
    if (ts.isPropertyAccessExpression(node)) return this.readProperty(node);
    if (ts.isCallExpression(node)) return this.readCall(node);
    return 'unknown';
  }

  private readIdentifier(node: ts.Identifier): Root {
    const name = node.text;
    if (name === '__dirname' || name === '__filename' || this.repoHelpers.has(name)) return 'repo';
    const binding = lookupBinding(node);
    if (binding?.kind !== 'const') return 'unknown';
    const declaration = binding.initializer;
    const known = this.memo.get(declaration);
    if (known !== undefined) return known;
    if (this.active.has(declaration)) return 'unknown';
    this.active.add(declaration);
    const root = this.read(declaration);
    this.active.delete(declaration);
    this.memo.set(declaration, root);
    return root;
  }

  private readProperty(node: ts.PropertyAccessExpression): Root {
    const text = node.getText();
    if (/^import\.meta\.(?:dirname|dir|filename|url|path)$/u.test(text)) return 'repo';
    if (/^process\.env\.(?:TMPDIR|TEMP|TMP)$/u.test(text)) return 'temp';
    return 'unknown';
  }

  private isProcessCwd(callee: ts.Expression): boolean {
    if (ts.isIdentifier(callee)) return this.bindings.cwdNames.has(callee.text);
    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === 'cwd' &&
      ts.isIdentifier(callee.expression) &&
      this.bindings.processNames.has(callee.expression.text)
    );
  }

  private readCall(node: ts.CallExpression): Root {
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (name === null) return 'unknown';
    if (this.repoHelpers.has(name)) return 'repo';
    if (this.isProcessCwd(callee)) return this.cwdMoves ? 'unknown' : 'repo';
    if (name === 'tmpdir') return 'temp';
    if (TEMP_MAKERS.has(name)) {
      // Only a folder made under the temp directory is one: `mkdtemp(join(process.cwd(), '.tmp-'))` is inside the tree.
      const [prefix] = node.arguments;
      return prefix === undefined ? 'unknown' : this.read(prefix);
    }
    if (name === 'dirname' || name === 'fileURLToPath' || name === 'realpathSync' || name === 'realpath') {
      const [first] = node.arguments;
      return first === undefined ? 'unknown' : this.read(first);
    }
    if (PATH_BUILDERS.has(name)) {
      // `resolve` lets the last absolute segment win, `join` starts from the first.
      const args = name === 'resolve' ? [...node.arguments].reverse() : [...node.arguments];
      for (const argument of args) {
        const root = this.read(argument);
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
        const roots = new RootReader(repoHelpers, bindings, /\bchdir\s*\(/u.test(source));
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
