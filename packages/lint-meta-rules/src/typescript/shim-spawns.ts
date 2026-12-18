import ts from 'typescript';

import { collectModuleBindings, lookupBinding, type ModuleBindings, parseSource, unwrap } from './parse';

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
 * Only the functions of `child_process` count: `spawn` from cross-spawn, nano-spawn, execa or
 * a pty library, and any other `obj.spawn`, are different APIs that find the `.cmd` themselves.
 * A name is resolved through the binding visible where it is used, so two functions that
 * each declare `const cmd` never see each other's.
 *
 * Not followed on purpose: a program chosen by a condition (the POSIX branch of
 * an inline `win32 ? ... : ...` fallback is correct), and a value from another
 * module, a method or an object property (`plan.command` from a spawn-plan
 * helper is the intended shape).
 */

const SPAWN_FUNCTIONS: ReadonlySet<string> = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

const CHILD_PROCESS: ReadonlySet<string> = new Set(['child_process', 'node:child_process']);

/** One spawn of a shim. */
export interface ShimSpawn {
  /** 1-based line of the spawn, or of the call that feeds a wrapper. */
  readonly line: number;
  /** The shim as written: a bare name or a path. */
  readonly program: string;
  /** `literal`, `const <name>`, or `<wrapper>() -> <spawn>`. */
  readonly via: string;
  /** `shell-args` when a `shell` option is passed but the arguments are not all string literals. */
  readonly reason: 'no-shell' | 'shell-args';
}

interface Context {
  readonly source: ts.SourceFile;
  readonly calls: readonly ts.CallExpression[];
  readonly shims: ReadonlySet<string>;
  readonly helpers: ReadonlySet<string>;
  readonly child: ModuleBindings;
}

function isBinPath(text: string): boolean {
  return /(?:^|[\\/])\.bin[\\/]/u.test(text);
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
}

function isRequireOfChildProcess(node: ts.Expression): boolean {
  const inner = unwrap(node);
  if (!ts.isCallExpression(inner) || !ts.isIdentifier(inner.expression) || inner.expression.text !== 'require') {
    return false;
  }
  const [argument] = inner.arguments;
  return argument !== undefined && ts.isStringLiteralLike(argument) && CHILD_PROCESS.has(argument.text);
}

/** Whether `identifier` refers to one of the declarations that bound a `child_process` name. */
function boundToChildProcess(identifier: ts.Identifier, child: ModuleBindings): boolean {
  const node = lookupBinding(identifier)?.node;
  return node !== undefined && child.declarations.has(node);
}

/** The `child_process` function a call is (`spawn`, `spawnSync`, `execFile`, `execFileSync`), or null. */
function spawnName(call: ts.CallExpression, child: ModuleBindings): string | null {
  const callee = call.expression;
  let name: string | null = null;
  if (ts.isIdentifier(callee)) {
    name = boundToChildProcess(callee, child) ? (child.functions.get(callee.text) ?? null) : null;
  } else if (ts.isPropertyAccessExpression(callee)) {
    const receiver = callee.expression;
    const viaBinding =
      ts.isIdentifier(receiver) && child.namespaces.has(receiver.text) && boundToChildProcess(receiver, child);
    if (viaBinding || isRequireOfChildProcess(receiver)) name = callee.name.text;
  }
  return name !== null && SPAWN_FUNCTIONS.has(name) ? name : null;
}

/** The expression an identifier is a `const` for, where it is written, or the node itself. */
function followConst(expression: ts.Expression, seen: ReadonlySet<ts.Node> = new Set()): ts.Expression {
  const node = unwrap(expression);
  if (!ts.isIdentifier(node) || seen.has(node)) return node;
  const binding = lookupBinding(node);
  return binding?.kind === 'const' ? followConst(binding.initializer, new Set([...seen, node])) : node;
}

/** The shim a program expression names, as written, or null. */
function shimOf(
  expression: ts.Expression,
  context: Context,
  seen: ReadonlySet<ts.Node> = new Set(),
): { readonly program: string; readonly via: string } | null {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node)) {
    return context.shims.has(node.text) || isBinPath(node.text) ? { program: node.text, via: 'literal' } : null;
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    if (name !== null && context.helpers.has(name)) return null;
    // A path assembled from segments: `join(root, 'node_modules', '.bin', 'tsx')`.
    const segments = node.arguments.filter(ts.isStringLiteralLike).map((arg) => arg.text);
    const bin = segments.indexOf('.bin');
    return bin !== -1 || segments.some(isBinPath)
      ? { program: segments.slice(bin === -1 ? 0 : bin).join('/'), via: 'literal' }
      : null;
  }
  if (ts.isIdentifier(node) && !seen.has(node)) {
    const binding = lookupBinding(node);
    if (binding?.kind !== 'const') return null;
    const found = shimOf(binding.initializer, context, new Set([...seen, node]));
    return found === null ? null : { program: found.program, via: `const ${node.text}` };
  }
  return null;
}

/** The nearest named function a node sits in, past any anonymous callback, and its parameter names. */
function enclosingFunction(node: ts.Node): { readonly name: string; readonly params: readonly string[] } | null {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) || ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
      const name =
        ts.isFunctionDeclaration(current) && current.name !== undefined
          ? current.name.text
          : ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)
            ? current.parent.name.text
            : null;
      if (name === null) continue;
      return { name, params: current.parameters.map((param) => (ts.isIdentifier(param.name) ? param.name.text : '')) };
    }
  }
  return null;
}

/** The object literal an options argument is, written inline or as a same-scope `const`. */
function optionsObject(argument: ts.Expression): ts.ObjectLiteralExpression | null {
  const node = followConst(argument);
  return ts.isObjectLiteralExpression(node) ? node : null;
}

/** Whether a spawn call passes an options object with a `shell` that is not `false`. */
function passesShell(call: ts.CallExpression): boolean {
  return call.arguments.slice(1).some((argument) => {
    const options = optionsObject(argument);
    return (
      options !== null &&
      options.properties.some(
        (property) =>
          (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
          ts.isIdentifier(property.name) &&
          property.name.text === 'shell' &&
          !(ts.isPropertyAssignment(property) && property.initializer.kind === ts.SyntaxKind.FalseKeyword),
      )
    );
  });
}

/** Whether an argument list is absent, an options object (no list), or an array of string literals. */
function constantArguments(argument: ts.Expression | undefined): boolean {
  if (argument === undefined) return true;
  if (optionsObject(argument) !== null) return true;
  const node = followConst(argument);
  return ts.isArrayLiteralExpression(node) && node.elements.every((element) => ts.isStringLiteralLike(element));
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

/**
 * Every shim `text` spawns, directly or through a local wrapper. A spawn under a
 * `shell` option is left alone while its program and arguments are constants: cmd.exe
 * finds the `.cmd`, and it only re-parses what the file wrote itself.
 */
export function findShimSpawns(
  file: string,
  text: string,
  shims: ReadonlySet<string>,
  helpers: ReadonlySet<string> = new Set(),
): readonly ShimSpawn[] {
  const source = parseSource(file, text);
  const calls: ts.CallExpression[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const context: Context = {
    source,
    calls,
    shims,
    helpers,
    child: collectModuleBindings(source, (name) => CHILD_PROCESS.has(name)),
  };
  const found: ShimSpawn[] = [];
  for (const call of calls) {
    const spawn = spawnName(call, context.child);
    const program = call.arguments[0];
    if (spawn === null || program === undefined) continue;
    const shell = passesShell(call);

    const direct = shimOf(program, context);
    if (direct !== null) {
      if (shell && constantArguments(call.arguments[1]) && ts.isStringLiteralLike(followConst(program))) continue;
      found.push({ line: lineOf(source, call), ...direct, reason: shell ? 'shell-args' : 'no-shell' });
      continue;
    }

    const programName = followConst(program);
    if (!ts.isIdentifier(programName)) continue;
    const wrapper = enclosingFunction(call);
    const index = wrapper?.params.indexOf(programName.text) ?? -1;
    if (wrapper === null || index === -1) continue;
    const argsParam = call.arguments[1];
    const argsIndex =
      argsParam !== undefined && ts.isIdentifier(unwrap(argsParam)) ? wrapper.params.indexOf((unwrap(argsParam) as ts.Identifier).text) : -1;
    for (const use of calls) {
      if (!ts.isIdentifier(use.expression) || use.expression.text !== wrapper.name) continue;
      const argument = use.arguments[index];
      const shim = argument === undefined ? null : shimOf(argument, context);
      if (shim === null) continue;
      if (shell) {
        // The wrapper passes the shell itself: constant arguments are safe, from the spawn or from this call.
        const constant = argsIndex === -1 ? constantArguments(argsParam) : constantArguments(use.arguments[argsIndex]);
        if (constant) continue;
      }
      found.push({
        line: lineOf(source, use),
        program: shim.program,
        via: `${wrapper.name}() -> ${spawn}`,
        reason: shell ? 'shell-args' : 'no-shell',
      });
    }
  }
  return found;
}
