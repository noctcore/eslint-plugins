# @noctcore/eslint-utils

**Docs:** [noctcore.github.io/eslint-plugins](https://noctcore.github.io/eslint-plugins/)

The shared rule creator and AST helpers behind the `@noctcore/eslint-plugin-*` packages. It is
primarily an internal building block: you get it as a dependency of those plugins and do not need to
install it yourself to use them.

## Install

```sh
bun add @noctcore/eslint-utils   # or npm i / pnpm add
```

Peer dependencies: `eslint` 9 or 10 and `typescript` 5 or 6.

## What it exports

- `makeCreateRule(domain)`: a typed `RuleCreator` whose rules link their `meta.docs.url` to
  `https://noctcore.github.io/eslint-plugins/rules/<domain>/<rule>/`.
- `AST_NODE_TYPES`, `ESLintUtils` and the `TSESLint` / `TSESTree` types, re-exported from
  `@typescript-eslint/utils` so a plugin needs only this one dependency.

File scope:

- `fileMatchesAnyGlob(context.filename, globs, context.cwd)`: the matcher for file-scope options
  such as `allowIn`. A glob is tried against the absolute path, the path relative to `cwd` and the
  path relative to the workspace root (`findRepoRoot`), so a repo-relative `apps/server/**` works
  like a flat-config `files` glob and `**/server/**` works from anywhere. A leading `./` is
  ignored. `fileScopeCandidates(filename, cwd)` lists those spellings.
- `findRepoRoot(dir)`: the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`
  (`ROOT_MARKERS`), cached per directory. `relativeInside(file, dir)` is the string-only relative
  path, null outside `dir`, and treats Windows drive letters without regard to case.
- `matchesAnyGlob(path, globs)`: true when the path (backslashes normalised to `/`) matches any
  glob, anchored at both ends. Supports `**` (a leading `**/` also matches zero directories), `*`,
  `?` and `{a,b}` alternation with wildcards and nesting inside. Use it for globs over module
  specifiers or names; use `fileMatchesAnyGlob` for the linted file.
- `globToRegExp(glob)`: the compiled, cached RegExp behind it. `toPosixPath(path)` normalises
  separators.

Files a rule reads:

- `createFileCache(parse)`: a per-file cache keyed on path and mtime, so an editor session sees an
  edited schema or catalog without restarting the ESLint server. `get(file)` returns the parsed
  value, or `undefined` when the file is missing, not a regular file, or unreadable.

AST:

- `calleePath(node, { allowThis })`: dotted path of a callee (`client.http.get`), or null for any
  other shape; `allowThis` accepts `this.logger.info`.
- `calleeName(callee)`: the called name only (`mask` for `utils.mask(x)`, `this.a.mask(x)` or
  `make().mask(x)`), or null for computed access.
- `runnerName(callee)`: root identifier of a test-runner call (`describe.each(t)(...)` gives
  `describe`).
- `enclosingFunction(node)`, `isFunctionNode(node)` and the `FunctionNode` type.
- `walkSome(root, visitorKeys, predicate)` and `forEachDescendant(root, visitorKeys, visit)`: walk a
  subtree over `context.sourceCode.visitorKeys`, never following `parent`.
- `isSelfOrAncestor`, `unwrapTypeWrappers` (peels `as`, `satisfies`, `!`, `<T>x`) and
  `isStaticMemberAccess(node, 'process', 'env')` (dot and computed string forms).

Path containment:

- `isContainedBefore(sink, context)`: true when a containment test of a resolved path decides
  whether `sink` runs: an `if` before it that returns, throws, breaks or continues when the path is
  outside, an `if`, `?:`, `&&` or `||` around it, or a configured guard called as a statement
  before it, all in the function that holds the sink. The tests are `full.startsWith(base + sep)`
  (the base must end in a separator), a `path.relative(base, full)` result refused when it climbs
  and when it is absolute, and a guard call. `PathContainmentContext` tells it how the rule names
  `path` functions, the separator, the resolved value, a fixed base and guard calls.
- Its parts: `isGuardedByBranchBefore`, `isGuardedByLogicalBefore`, `isAssertedBefore`,
  `containmentGuard`, `failsOutside`, `holdsInside`, `isStartsWithBase`, `endsInSeparator`,
  `isBroadBase` (`'/'`, `''`, `'.'`, `path.sep`, `process.cwd()`, `path.resolve()`, `path.join()`
  and anything built only from such parts are not bases), `isProcessCwd` and `singleInitializer`.
  Inline `path.relative(base, full)` refusals pair up only when the call cannot differ from one
  evaluation to the next: no member read, call or write in its arguments, no name that may be
  written in between (also through the global object), and no converted name that is not known
  to hold a primitive. A binding the base reads is that base only when nothing that can still
  run before the test writes it (an earlier statement, a branch, a closure, or another name
  that holds it, including a destructured alias `const [b] = [a]`). A `for...of` or `for...in`
  variable is the collection it walks, and a `for...of` of an array is a base only when every
  element is. A `let` or `var` beside a
  direct `eval` or a `with` is not that base even with no assignment. A parameter stays a base.
  A write that can only run after the test leaves the initializer in place.
- `isContainmentTestedResult(call, context)`: true when the result of a call is kept in a `const`
  and a containment test of that binding decides a later read of it, or exits as a later
  statement of the same block, and every use of the result is a guarded read, a read the test
  makes, or text in the message of the error thrown for a path outside
  (`const real = fs.realpathSync(full); if (!real.startsWith(base + sep)) throw ...`). Such a
  `realpath` call is the check against symbolic links, not a use of the path.
- `isFixedValue(node, sourceCode, isUntrusted)`: true when the value is fixed text the author
  wrote, read through its bindings. It is an allow-list: literals, templates and `+` of fixed
  parts, `process.cwd()`, `process.env.NAME`, `__dirname`, string-returning functions bound to
  the real module with fixed arguments, a binding another module exports read as it is, a plain
  `const` name with a fixed initializer, and a member of a `const` object or array literal that
  is only ever read by member and not exported. `process.env.NAME` counts only in a file that
  never changes the environment. A local function call, a class member, a global, a parameter,
  a member of an import, a `let`, any other destructured binding and a holder that is written,
  exported or handed on are not fixed.

Filesystem sinks:

- `fsPathSink(name)`: the row of the fs table for a function name (`readFile`, `rmSync`), or null
  when the function takes no path. A row (`FsPathSink`) has the indexes of the path arguments
  (`paths`: `[0]`, or `[0, 1]` for `copyFile`, `cp`, `link`, `rename` and `symlink`), whether the
  call acts on a directory as well as a file (`directory`: `rm`, `rmdir`, `readdir`, `opendir`,
  `cp`, `rename`, `chmod`, `lchmod`, `chown`, `lchown`, `symlink`), the operation it belongs to and
  the forms that carry the name (`callback`, `sync`, `promises`), and what the argument is
  (`takes`: `path`, `prefix` for `mkdtemp`, `pattern` for `glob`; `fsArgumentLabel(row)` words it
  for a report). `FS_PATH_SINKS` is the whole
  table by name. A test pins it against the functions of `node:fs` and `node:fs/promises`, so a
  function Node adds has to be classified before the suite passes again.
- `FS_MODULE_SPECIFIERS`: the specifiers the functions come from (`fs`, `node:fs`, Electron's
  `original-fs`, `fs/promises`, `node:fs/promises`) with the namespace each one is, and
  `FS_PROMISES_MEMBER` for `fs.promises`.

Scope lookups:

- `findVariable(scope, nameOrNode)` and `getInnermostScope(scope, node)`: drop-ins for the
  `ASTUtils` functions of the same name, with the same arguments and the same result for every
  input. They index each scope's child scopes once (cached per scope, so nothing outlives the
  file), so looking up a module-level name in a file with thousands of functions does not scan
  every function each time. `variableOf(node, sourceCode)` is `findVariable(sourceCode.getScope(node), node)`.

Logger calls:

- `loggerCallMatcher(options)` and `loggerCallMethod(call, matcher)`: structural detection of
  `<logger>.<method>(...)`, including `this.logger.info(...)`; `DEFAULT_LOGGERS`,
  `DEFAULT_LOG_METHODS` and `loggerCallOptionProperties` (the `loggers` / `methods` option schema).

## Example

```ts
import { AST_NODE_TYPES, makeCreateRule } from '@noctcore/eslint-utils';

const createRule = makeCreateRule('security');

export const noEvalRule = createRule({
  name: 'no-eval',
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `eval()`.' },
    schema: [],
    messages: { noEval: 'Do not call `eval()`.' },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type === AST_NODE_TYPES.Identifier && node.callee.name === 'eval') {
          context.report({ node, messageId: 'noEval' });
        }
      },
    };
  },
});
```

## License

MIT
