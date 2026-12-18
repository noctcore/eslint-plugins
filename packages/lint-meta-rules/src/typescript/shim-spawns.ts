import ts from 'typescript';

import { parseSource } from './parse';

/**
 * Finds a child process started through a shim Node cannot spawn on Windows.
 *
 * A package manager (`pnpm`, `npx`, ...) and every `node_modules/.bin` entry is a
 * shell script on macOS and Linux and a `.cmd` beside it on Windows. libuv only
 * searches PATH for `.com` and `.exe`, and Node refuses a `.cmd` without a shell,
 * so each of these fails there: `spawn('pnpm', ...)`,
 * `spawnSync(join(root, 'node_modules', '.bin', 'tsc'), ...)`.
 *
 * Read from the syntax tree of one file at a time, following the three shapes the
 * program argument of `spawn`, `spawnSync`, `execFile` or `execFileSync` takes:
 *
 *   1. a string: `spawnSync('pnpm', ...)`, or `'node_modules/.bin/prisma'`;
 *   2. a `const` in the same file whose value is such a string, or a path built
 *      with a `'.bin'` segment;
 *   3. a parameter of a named function that hands it straight to the spawn,
 *      reported at each call of that function passing (1) or (2).
 *
 * A spawn that passes a `shell` option (anything but a literal `false`) is not
 * reported when its program is a string literal and its arguments are an array of
 * string literals: cmd.exe finds the `.cmd` then, and it re-parses every
 * argument, so only constant ones are safe there.
 *
 * Not followed on purpose: a program chosen by a condition (the POSIX branch of
 * an inline `win32 ? ... : ...` fallback is correct), and a value from another
 * module, a method or an object property (`plan.command` from a spawn-plan
 * helper is the intended shape).
 */

const SPAWN_FUNCTIONS: ReadonlySet<string> = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

/** One spawn of a shim. */
export interface ShimSpawn {
  /** 1-based line of the spawn, or of the call that feeds a wrapper. */
  readonly line: number;
  /** The shim as written: a bare name or a path. */
  readonly program: string;
  /** `literal`, `const <name>`, or `<wrapper>() -> <spawn>`. */
  readonly via: string;
}

interface FileScan {
  readonly source: ts.SourceFile;
  /** Every `const <identifier> = <expr>` in the file, by name. */
  readonly consts: ReadonlyMap<string, readonly ts.Expression[]>;
  readonly calls: readonly ts.CallExpression[];
}

function isBinPath(text: string): boolean {
  return /(?:^|[\\/])\.bin[\\/]/u.test(text);
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
}

function scanFile(file: string, text: string): FileScan {
  const source = parseSource(file, text);
  const consts = new Map<string, ts.Expression[]>();
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      consts.set(node.name.text, [...(consts.get(node.name.text) ?? []), node.initializer]);
    }
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { source, consts, calls };
}

interface ShimSearch {
  readonly shims: ReadonlySet<string>;
  readonly helpers: ReadonlySet<string>;
}

/** The shim a program expression names, as written, or null. Follows an identifier to its `const` once per name. */
function shimOf(
  expression: ts.Expression,
  scan: FileScan,
  search: ShimSearch,
  seen: ReadonlySet<string> = new Set(),
): { readonly program: string; readonly via: string } | null {
  if (ts.isStringLiteralLike(expression)) {
    const text = expression.text;
    return search.shims.has(text) || isBinPath(text) ? { program: text, via: 'literal' } : null;
  }
  if (ts.isCallExpression(expression)) {
    const name = calleeName(expression);
    if (name !== null && search.helpers.has(name)) return null;
    // A path assembled from segments: `join(root, 'node_modules', '.bin', 'tsx')`.
    const segments = expression.arguments.filter(ts.isStringLiteralLike).map((arg) => arg.text);
    const bin = segments.indexOf('.bin');
    return bin !== -1 || segments.some(isBinPath)
      ? { program: segments.slice(bin === -1 ? 0 : bin).join('/'), via: 'literal' }
      : null;
  }
  if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
    for (const initializer of scan.consts.get(expression.text) ?? []) {
      const found = shimOf(initializer, scan, search, new Set([...seen, expression.text]));
      if (found !== null) return { program: found.program, via: `const ${expression.text}` };
    }
  }
  return null;
}

/** The named function a node sits in, and its parameter names, or null. */
function enclosingFunction(node: ts.Node): { readonly name: string; readonly params: readonly string[] } | null {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) || ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
      const name =
        ts.isFunctionDeclaration(current) && current.name !== undefined
          ? current.name.text
          : ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)
            ? current.parent.name.text
            : null;
      if (name === null) return null;
      return { name, params: current.parameters.map((param) => (ts.isIdentifier(param.name) ? param.name.text : '')) };
    }
  }
  return null;
}

/** Whether a spawn call passes an options object literal with a `shell` that is not `false`. */
function passesShell(call: ts.CallExpression): boolean {
  return call.arguments
    .slice(1)
    .some(
      (argument) =>
        ts.isObjectLiteralExpression(argument) &&
        argument.properties.some(
          (property) =>
            (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
            ts.isIdentifier(property.name) &&
            property.name.text === 'shell' &&
            !(ts.isPropertyAssignment(property) && property.initializer.kind === ts.SyntaxKind.FalseKeyword),
        ),
    );
}

/** A spawn under a shell is left alone when the program is a literal and the arguments are an array of literals. */
function constantUnderShell(call: ts.CallExpression): boolean {
  const [program, args] = call.arguments;
  return (
    passesShell(call) &&
    program !== undefined &&
    ts.isStringLiteralLike(program) &&
    args !== undefined &&
    ts.isArrayLiteralExpression(args) &&
    args.elements.every((element) => ts.isStringLiteralLike(element))
  );
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

/** Every shim `text` spawns, directly or through a local wrapper. */
export function findShimSpawns(
  file: string,
  text: string,
  shims: ReadonlySet<string>,
  helpers: ReadonlySet<string> = new Set(),
): readonly ShimSpawn[] {
  const scan = scanFile(file, text);
  const search: ShimSearch = { shims, helpers };
  const found: ShimSpawn[] = [];
  for (const call of scan.calls) {
    const name = calleeName(call);
    const spawn = name !== null && SPAWN_FUNCTIONS.has(name) ? name : null;
    const program = call.arguments[0];
    if (spawn === null || program === undefined || constantUnderShell(call)) continue;

    const direct = shimOf(program, scan, search);
    if (direct !== null) {
      found.push({ line: lineOf(scan.source, call), ...direct });
      continue;
    }

    if (!ts.isIdentifier(program)) continue;
    const wrapper = enclosingFunction(call);
    const index = wrapper?.params.indexOf(program.text) ?? -1;
    if (wrapper === null || index === -1) continue;
    for (const use of scan.calls) {
      if (!ts.isIdentifier(use.expression) || use.expression.text !== wrapper.name) continue;
      const argument = use.arguments[index];
      const shim = argument === undefined ? null : shimOf(argument, scan, search);
      if (shim !== null) {
        found.push({ line: lineOf(scan.source, use), program: shim.program, via: `${wrapper.name}() -> ${spawn}` });
      }
    }
  }
  return found;
}
