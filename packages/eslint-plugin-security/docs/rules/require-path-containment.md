# `noctcore-security/require-path-containment`

> Request-shaped input reaching `path.join` / `path.resolve` or the path of an `fs` call without a containment test is a path-traversal sink.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

```ts bad
// `../../../etc/passwd` escapes the intended directory
const file = path.join(baseDir, req.params.file);
```

A crafted `req.params.file` of `../../etc/passwd` walks out of `baseDir` and reads an arbitrary file.
The safe pattern is to resolve, then verify the result still lives under the base directory and a
separator before touching the filesystem:

```ts good
// verify containment
const resolved = path.resolve(baseDir, req.params.file);
if (!resolved.startsWith(baseDir + path.sep)) throw new ForbiddenError();
```

The separator matters: without it, `/srv/app-evil/secret` passes a test for `/srv/app`.

## What it flags

Deliberately **narrow** to stay high-precision without type information. It fires only when:

- a member expression rooted at a request object (`req.*` / `request.*` by default, see
  `requestObjects`) is passed **directly** into `join` or `resolve` from `path` / `node:path`,
  written as `path.join`, through a default or namespace import under any name, or as an imported
  `join` / `resolve` (renamed or not), **and**
- the joined value is never tested for containment in the same function.

"Directly" means the requester's text as it came in. That is the member itself, a binding that
holds it (`const name = req.params.name`, a `let` or `var` never written again), an object or
array literal that holds it, a same-file helper whose whole body returns it, the value of a callback
(`[x].forEach((v) => ...)`), and also:

- a binding destructured from a request value: `const { name } = req.params`,
  `const { params: { name } } = req`, `const { name = 'index' } = req.query`,
  `const [first] = req.body.names`, `const { ...rest } = req.params` then `rest.name`, and the
  one pattern assignment that fills a binding declared without a value (`({ name } = req.params)`);
- a member of a binding that holds a request value: `const q = req.query` then `q.name`;
- a member of a spread copy: `const copy = { ...req.params }` then `copy.name`. A key the copy
  sets after the spread (`{ ...req.params, name: 'fixed.txt' }`) is the author's text.
- a name read inside the body of a `with` whose object is a request object or a member of one,
  when the name is declared outside that body or not at all: the object may supply it, so
  `with (req.query) { fs.unlinkSync('/srv/files/' + name) }` reads `req.query.name`.

A containment test does not hold for a read inside a `with` body of a name declared outside that
body, whatever the `with` object is: in `if (!full.startsWith(ROOT)) return; with (o) {
fs.readFileSync(full) }` the read may be `o.full`, so the sink is reported. A test written inside a
`with` body that reads such a name proves nothing either, and inside `with (req.query)` that
includes `req` and `path` themselves: a literal allowlist test of `req.query.f`, a regex test of a
name declared before the `with`, and a full `path.resolve` and `startsWith` check all still report.
Declare what the test and the sink read inside the body, or move the `with` out.

A value that went through any other call (`clean(req.params.file)`, `name.trim()`), a template or a
`+` is not read at the join; the fs sink check below follows it.

```ts bad
import path from 'node:path';

export function invoicePath(req) {
  const { name } = req.params;
  return path.join(invoicesDir, name);
}
```

```ts bad
import { join } from 'node:path';

export function download(req) {
  return join(uploadsDir, req.params.file);
}
```

A test takes the joined value and a base the requester does not pick:

- `full.startsWith(base + sep)`, where the base ends in a separator (`base + path.sep`,
  `` `${base}/` ``, a literal `'/srv/app/'`, or a `const` holding one of those);
- a `path.relative(base, full)` result refused both when it climbs and when it is absolute
  (`path.isAbsolute(rel)`): on Windows, `relative` across drives returns an absolute path that does
  not start with `..`. A climb is refused by `rel.startsWith('..')`, or by both `rel === '..'` and
  `rel.startsWith('..' + path.sep)`. Every refusal has to read the same result: one binding, or
  inline `path.relative(...)` calls with the same argument tokens (string text as written) that
  cannot differ from one call to the next. Their arguments read no member (it may be a getter),
  call, await or write nothing, and name no binding that may be written in between, and no global
  the file writes, by name or through the global object (`globalThis.BASE = x`, `window[key] = x`,
  `Object.assign(globalThis, o)`, and any other use of the global object that is not a plain
  read, such as `(w || globalThis).BASE = x` or a default value `g = globalThis`; a member read
  under a fixed key, `typeof window !== 'undefined'` and a comparison write nothing). One kind of write to a `let` base does not count, because the test can never see it: a
  write in a later statement of the block that holds the statement with the test, in the same
  function and not in a closure, with no loop around that block, when the binding is declared in
  that function and the function names no `eval`, `with` or `arguments`. Every other write counts:
  before or inside the test's statement, in a `case` test or a `finally`, in another branch, in a
  closure, in a loop, a second declaration. A name that is
  converted on the way (`` `${base}/sub` ``, `base + '/sub'`) has to hold a primitive, so that
  converting it runs no code: a `const` (or a `let` never written) initialised to a string, a
  number, a template, an operator result, `String(x)`, `process.cwd()`, `process.env.NAME` (also
  with `||` or `??` and a string), `__dirname`, `import.meta.dirname`, or the result of a function
  known to return a string when its callee is bound to the real module by an import or the
  global `require` (and the file writes no member of that module binding): `path.*`, `os.tmpdir()`, `os.homedir()`, `fileURLToPath(...)`, Electron's
  `app.getPath(...)`. An object's `toString` may answer differently each time, and a parameter, an
  import of unknown type or any other call result is not known to be a string; store the
  `path.relative` result in a `const` and test that instead. A name handed over as it is
  (`path.relative(base, full)`) needs no such proof: `path.relative` throws on anything but a
  string;
- a call to a helper named in `containmentGuards` that takes the joined value.

A base every path is under proves nothing: `'/'`, `''`, `'.'`, `'./'`, `path.sep`,
`process.cwd()`, `path.resolve()`, `path.join()` and anything built only from such parts
(`` `${process.cwd()}` ``, `process.cwd() + '/'`, `path.resolve('.')`, `path.join(process.cwd())`)
are not bases, for `startsWith` and for `relative`. A `let` base that is only written after the
test (see above for what counts as after) still holds its initializer when the test runs, so
`let base = '/'` is read as `'/'`. A write that can run before the test ends is not that
initializer, whatever it stores, and the test does not count. That includes an earlier statement,
a branch, a closure, and another name that holds the binding (`const b = a` when `a` is written
that way, and the same through a destructuring: `const [b] = [a]`, `const { b } = { b: a }`),
and it includes a `path.relative` result stored before the refusals:
`let b = BASE; b = '/'; const rel = path.relative(b, full)`.
A destructuring whose initializer is missing, or whose pattern the walk cannot read, is not a base.
A `let` or `var` in a function or module that calls `eval` directly, or that has a `with`, is not
a base either, even when the file shows no assignment to it. A `const` is not affected by that.
A parameter is treated as a fixed base; a caller that passes a request-derived directory is not followed.
A `for...of` or `for...in` variable is the collection it walks (`for (const b of [a])`). A `for...of` of an array literal (written in the loop head or held in a settled binding, also through another name or a member) is a base only when every element is, so `for (const root of ['/srv/b', '/'])` and `const ROOTS = [BASE, '/']; for (const r of ROOTS)` are not.

A base read as a member (`cfg.root`, the elements a `for...of` walks, a key a destructuring reads)
is not a base when that member can change before the test ends: a write to it, to a member above
or under it, or under a key that is not fixed (`cfg.root = '/'`, `cfg.root.x = 1`, `cfg[k] = x`,
`ROOTS[0] = x`, `ROOTS.length = 0`), the same through another name that holds the object
(`const p = cfg; p.root = '/'`), a method that may write it (`ROOTS.push('/')`, `cfg.reset()`,
also on an import of a local module or a package: `import cfg from './cfg'; cfg.setRoot(x)`),
and the object handed to a call, a tagged template, stored or exported (`mutate(cfg)`,
`Object.assign(cfg, o)`, `Reflect.set(cfg, 'root', '/')`, `` tag`${cfg}` ``, `registry.cfg = cfg`).
A write through an alias of an object made outside the function (at module level or in an outer
function) counts even after the test: the next call reads the object it left. Any call outside a
short list of reading calls counts as one that may write the object, a logger included
(`logger.info(cfg)`, `debug('cfg', cfg)`): pass the member you need (`logger.info(cfg.root)`)
instead. A write to another fixed key (`cfg.hits++`, `cfg.cache.x = 1`, `ROOTS.label = 'x'`)
leaves it as it was, and so do handing the member itself on (`log(cfg.root)`), a method of a Node
built-in module (`os.setPriority(0)`), and the reading calls: `JSON.stringify(cfg)` (with no
replacer function), `structuredClone(cfg)`, any `console` method, `util.inspect`, `util.format`
and `util.isDeepStrictEqual` of `node:util`, `Object.keys` and its kin, `Array.from(list)` (not
with a third argument), and the array methods that only read (`ROOTS.join(',')`, `ROOTS.map(fn)`).
The value is read for broadness too: an entry of an object or array literal
(`const o = { c: '/' }` then `path.relative(o.c, full)`), a destructured literal
(`const [b] = ['/']`), and a destructuring default that may apply, because the value beside it may
be `undefined` (`const [b = '/'] = [maybe()]`, `const { root = '/' } = opts`), are not bases.

The test counts only when its result decides whether the joined value is used: an `if` that
returns, throws, breaks or continues when the path is outside (all that follows it is checked), an `if`, `?:`, `&&` or
`||` around the use, or a `containmentGuards` helper called as a statement before it. A test whose
result is ignored (`full.startsWith(base + sep);`), one that guards some other statement
(`if (inside) log()`), and one inside a nested function that may never run do not count:

```ts bad
import path from 'node:path';

export function resolveUpload(req) {
  const full = path.join(uploadsDir, req.params.file);
  if (full.startsWith(uploadsDir + path.sep)) console.log('inside');
  return full;
}
```

The joined value is the variable the join is stored in, plus any variable initialised from it
through `normalize`, `realpath`, or a one argument `join` / `resolve`. A join that adds another
segment (`join(full, req.query.name)`) makes a new value that needs its own test. A test of some
other string does not count:

```ts bad
// the guard tests the raw name, not the path that is used
function serve(req) {
  if (req.params.file.startsWith('.')) throw new ForbiddenError();
  return path.join(baseDir, req.params.file);
}
```

`path.normalize` on its own is not a test: it resolves `..` segments, so it happily returns a path
outside the base directory.

### Filesystem sinks

The path argument of an `fs` call is followed back through the function: `readFile`,
`writeFile`, `appendFile`, `unlink`, `rm`, `rmdir`, `mkdir`, `mkdtemp`, `readdir`, `stat`,
`mkdtempDisposable`, `lstat`, `statfs`, `exists`, `open`, `openAsBlob`, `opendir`, `access`,
`truncate`, `chmod`, `lchmod`, `chown`, `lchown`, `utimes`, `lutimes`, `createReadStream`,
`createWriteStream`, `readlink`, `realpath`, `watch`, `watchFile`, `unwatchFile`, `glob` and their
`Sync` forms, both paths of `copyFile`, `cp`, `rename`, `link` and `symlink`, and Express
`res.sendFile` / `res.download`. The fs functions are one table shared with
`llm/no-llm-output-to-sink` and `electron/no-renderer-setting-to-fs`, so the three rules read the
same ones. The fs module is recognised as `fs`, `fsp`, `fsPromises`, `fs.promises`, and a
static import, `require`, dynamic `import()` (awaited or not) or `import fs = require(...)` of
`fs`, `node:fs`, `fs/promises`, `node:fs/promises` or Electron's `original-fs` under any name, also inside a function
(`const { readFile } = await import('node:fs')`), with aliases (`const p = fs.promises`,
`const { unlink } = p`), named imports, a nested destructure
(`const { promises: { readFile } } = require('fs')`), type wrappers (`(fs as any).readFileSync`)
and string keys (`fs['readFileSync']`).

Arguments are read by position. An array literal spread in place keeps the positions
(`writeFile(...[dest], data)` checks `dest`). After a spread of unknown length
(`readFile(...args, name)`), any later argument may sit at a path position, so each is checked.

`fs-extra` (and `fs-extra/esm`) counts as an fs module too, with the functions it re-exports from
`fs` and its own: `emptyDir`, `ensureDir`, `mkdirp`, `mkdirs`, `ensureFile`, `createFile`,
`outputFile`, `outputJson`, `pathExists`, `readJson`, `writeJson`, `remove` and their `Sync`
forms, and both paths of `copy`, `move`, `ensureLink`, `createLink`, `ensureSymlink` and
`createSymlink`.

`res.sendFile(path, { root })` and `res.download(path, name, { root })` are checked on the `root`
instead: with a root, Express decodes the path, refuses any `..` segment and serves it under the
root. Fastify's `reply.sendFile` / `reply.download` (`@fastify/static`) serve under the root
registered with the plugin and refuse `..` segments, so only a root the call passes is checked:
`reply.sendFile(file, rootPath)`, `reply.sendFile(file, { root })` and
`reply.download(file, name, { root })`.

A root that confines nothing is not a root, and the served path is checked instead: `'/'`, `''`
(Express then serves the path as given), `null`, `path.sep`, the working directory or `/`
written another way (`'.'`, `'.//'`, `'/.'`, `process.cwd()`, `path.resolve()`, `path.join()`,
`path.resolve('.')`, `path.join(process.cwd())`, `` `${process.cwd()}` ``, `process.cwd() + '/'`: a
`resolve`, `join` or `normalize`, a template, a `+`, a `'...'.concat(...)` or a `[...].join('...')`
of such parts only), and an environment value that may be
unset or empty (`process.env.FILES`, `process.env.FILES ?? '/srv'`; `process.env.FILES || '/srv'`
falls back to a fixed root and counts). A spread after the root (`{ root: BASE, ...req.body.opts }`)
can replace it, so the spread value is checked as a root too, as is a spread options object with no
`root` (`reply.sendFile('a.txt', { ...req.query })`). A later key that sets `root` again
(`['root']`, `` [`root`] ``) replaces it, and so may a computed key the rule cannot read; their
values are checked as roots.

```ts bad
export function serve(req, res) {
  res.sendFile(req.params.file, { root: process.env.FILES_DIR });
}
```

The path is reported when request-shaped input reaches it through:

- `const` and `let` bindings (every assignment, including in `try` / `catch`), destructuring and
  `for...of`;
- string building (`+`, templates, `?:`, `||`, `??`);
- member access (`JSON.parse(x).value`, `parts[0]`) and object or array literals holding it,
  getters included;
- any call that takes it as an argument, receiver or callee (`decodeURIComponent(x)`,
  `x.split(',').join(' ')`, a closure `read()` built from it);
- `arr.push(x)` into an array that later becomes the path;
- a request object destructured in the body (`const { query } = req`), or a request field
  destructured from a handler's first parameter (`({ query }) => ...`,
  `({ params: { file } }) => ...`, under `query`, `params`, `body`, `headers`, `cookies`, `files`,
  `file` or `request`).

```ts bad
import fs from 'node:fs';

export function read(req, res) {
  const name = String(req.query.file).trim();
  res.send(fs.readFileSync('/srv/files/' + name, 'utf8'));
}
```

The flow stops at:

- `path.extname(x)` (an empty string, `.` or `.ext`: never `..`, no separator), a number conversion
  (`Number`, `parseInt`, `parseFloat`), or a callee named in `sanitizers`;
- a read from an in-file `const` table of literal file names (`FILES[id]`, `MAP.get(id)`);
- a confined schema's output, including a field of a parsed `z.object(...)`, whose regex admits no
  separator and cannot match `.`, `..` or an empty value;
- a binding the function checked before the call with an `if` that exits (or an `if` around the
  call): an allowlist (`includes` / `has` on in-file literals, `===` against literals), or a regex
  anchored at both ends, without the `m` flag or a `.`, that admits no `/`, `\` or `:` and cannot
  match `.`, `..` or an empty value (`/^[\w-][\w.-]*$/` passes, `/^[\w.-]+$/` does not).
  The check may be made on a value that holds the checked binding through exact moves (a `const`
  alias, a local function that returns its parameter unchanged, an entry of a `const` object or
  array literal that is only read, the one element an inline callback receives), when no binding on
  the way is assigned after its declaration and the checked binding is not a `var`. The result of
  the check may pass through such a function inside the test (`if (!forward(ok)) return;`) or reach
  the fs call inside a callback run where it is passed (`[ok].forEach((relay) => { if (!relay)
  return; ... })`, one parameter, in a callback that does not use its own name; an `async` one counts
  as [no-user-controlled-redirect](./no-user-controlled-redirect.md) describes), for a checked
  binding that is never written or changed after its declaration. A change made through the
  parameter of a callback that receives the value (`[name].forEach((v) => { v.push(y); })`) or
  through a type assertion (`(name as any)[0] = y`) is a change too;
- `path.basename(x)` stored in a binding that is refused as both `.` and `..` before the call
  (`if (name === '.' || name === '..') return`, `if (name.startsWith('.')) return`,
  `if (['.', '..'].includes(name)) return`, or a regex test that matches both), and as `''` too
  before a call that acts on a directory (`rm`, `rmdir`, `readdir`, `opendir`, `cp`, `rename`,
  `chmod`, `chown`, `symlink`, fs-extra `remove`, `emptyDir`, `copy`, `move`): `basename('/')`
  is `''` and `join(BASE, '')` is `BASE` itself, so `rmSync(join(BASE, name), { recursive: true })`
  deletes the whole base. `!name`, `name === ''`, `name.length === 0`, `''` in the list, or a regex
  that matches `''` (`/^\.{0,2}$/`) refuses it. A `g` or `y` regex
  counts only when it is written at the test, since a shared one keeps `lastIndex` between calls,
  and a `y` regex is read as anchored at the start: `/\.$/y.test('..')` is false).
  The check holds only for that binding read as it is: a part of it or a call on it is new text
  (`'...'` passes the check, and `path.parse('...').name` and `basename('...', extname('...'))`
  are `..`). A bare `basename`
  is not containment: `basename('..')` is `'..'`, so `join(BASE, basename(name), 'profile.json')`
  reads `BASE/../profile.json` and `rm(join(BASE, basename(name)), { recursive: true })` deletes
  the parent of `BASE`. Both refusals have to sit in one test;
- a path built by `join` / `resolve` (or `normalize`, `realpath`) when a containment test above
  takes it and runs before the call on every path to it: an `if` that exits, an `if` around the
  call, or a call to a `containmentGuards` helper as a statement before it. The tested path has to
  reach the call as it is: directly, through bindings, read back from an array or object literal
  (`[full][0]`, `{ value: full }.value`), or through a local function that only returns its
  parameter (plain parameters, never reassigned), also as one branch of `||`, `??` or `?:` whose
  other branch carries no request input (`full || '/srv/data/x'`). A path built from it after the test
  (`join(full, '..')`, `full + '/..'`, `` `${full}/..` ``, `[full, '..'].join('/')`,
  `p += '/..'`) is a new path the test says nothing about.

A request member checked against a literal allowlist
(`if (!allowed.includes(req.params.name)) return res.status(404).end()`) is clean where it is used
next, also directly in `join(BASE, req.params.name)`, as long as nothing can change that member or
an object on its path: a write (`req.params.name = x`, `req.params[key] = x`,
`(req.params as P).name = x`, `Object.assign(req.params, x)`), or an object on the path handed on
(`const p = req.params`, `const { params } = req`, `mutate(req)`), after which writes through the
alias are not seen. Only looking at the object (`if (req.params)`, `typeof req.params`) keeps it
clean. A regex check on a member does not count.

A proof holds only for the text it checked. Below a call that is not known to keep its arguments'
text, and below a member read of a checked value, the checks above no longer cut the flow. Calls
that keep the text are `path.join`, `path.resolve`, `path.normalize`, a one argument
`path.basename`, the global `String`, `encodeURIComponent` and `encodeURI` (not a local function
of that name), the checked value's own methods `toLowerCase`, `toUpperCase`, `toLocaleLowerCase`,
`toLocaleUpperCase`, `toString` and `valueOf`, and `join` or `concat` on a literal
(`[name, 'txt'].join('.')`, `'v1-'.concat(name)`). A method of any other object that takes the
checked value (`qs.join(name)`, `lib.concat(name)`, `x.toString(name)`) is not known to be the
string or array one. Everything else is new text: a decoder (`decodeURIComponent`, `atob`,
`Buffer.from(x, 'base64')`, and `new URL(x)` and `fileURLToPath`, which read `%2e%2e` as `..`),
another string method (`replace`, `slice`, `trim`, `normalize('NFKC')`), `path.parse(x).name`,
`basename(x, ext)`, a library or local helper. `%2e%2e` passes a dot check and decodes to `..`,
and `'a..'.slice(1)` is `..`. Decode first, then check.

```ts bad
import fs from 'node:fs';
import path from 'node:path';

export function remove(req) {
  // basename('..') is '..': this deletes the parent of /srv/files
  fs.rmSync(path.join('/srv/files', path.basename(String(req.query.file))), { recursive: true });
}
```

```ts good
import fs from 'node:fs';
import path from 'node:path';

export function remove(req) {
  const name = path.basename(String(req.query.file));
  // basename('/') is '': join('/srv/files', '') would delete the whole folder
  if (!name || name === '.' || name === '..') return;
  fs.rmSync(path.join('/srv/files', name), { recursive: true });
}
```

```ts good
import fs from 'node:fs';

const FILES = new Set(['terms.md', 'privacy.md']);

export function read(req, res) {
  const name = String(req.query.file).trim();
  if (!FILES.has(name)) return res.status(404).end();
  res.send(fs.readFileSync('/srv/files/' + name, 'utf8'));
}
```

A `join` with a `req.*` member as an argument (or a binding, literal holder, identity helper or
callback value that is that member) is reported once, at the join, not again at the fs call. A
request value the join check reads through destructuring, a spread copy or a binding that holds a
request object is reported at the join and at the fs call it reaches when the two are separate
statements (`const full = path.join(dir, name); fs.readFileSync(full)`), and once when the join
is written inside the fs call (`fs.readFileSync(path.join(dir, name))`) or inside the argument of
a helper that passes it to one (`load(path.join(dir, name))`): by the fs or helper check.

A callback's element parameter is followed back to the array the callback is handed to: `n` in
`req.body.names.forEach((n) => ...)`, and the same for `map`, `flatMap`, `filter`, `find`,
`findLast`, `findIndex`, `findLastIndex`, `some` and `every`, both parameters of a `sort` or
`toSorted` comparator, the accumulator and the element of `reduce` / `reduceRight`, and the value
of `promise.then((value) => ...)`. The parameter that receives the array itself
(`(n, i, all) => all[i]`) and a rest parameter over these (`(...args) => args[0]`) are followed
too. The index is not, nor a value read off `arguments`, nor the second handler of `then`. An
element of an array literal written in place (`[full, other].forEach((file) => ...)`) is that
element as it is, so a path checked before the call is still checked inside the callback. An
element of anything else (a binding that holds an array, the result of another array method)
carries what that value carries, like the binding of `for (const n of names)`: a check has to be
made inside the callback.

```ts bad
import fs from 'node:fs';
import path from 'node:path';

export function removeAll(req, res) {
  req.body.names.forEach((name) => fs.unlinkSync(path.join(uploadsDir, name)));
  res.sendStatus(204);
}
```

```ts good
import fs from 'node:fs';
import path from 'node:path';

export function removeAll(req, res) {
  req.body.names.forEach((name) => {
    const full = path.resolve(uploadsDir, name);
    if (!full.startsWith(uploadsDir + path.sep)) return;
    fs.unlinkSync(full);
  });
  res.sendStatus(204);
}
```

A checked path that an array method rebuilds on the way is a new path:
`[full].map((v) => v + '/..').forEach((u) => fs.readdirSync(u))` is reported even when `full` was
tested.

### Helpers

A call to a local function (a declaration, or a `const` or a `let` never reassigned that holds one)
that passes one of its parameters to an fs path with no containment check is reported at the call,
with the message id `unguardedFsHelper`, when request input reaches that argument. A destructured
parameter (`function load({ name })`, `([name])`) counts too: for an object literal argument, only
the keys whose bindings reach the path are checked.

The function is found when it is:

- called by its name, or by another name it was given (`const read = load; read(x)`);
- written in place and called (`(function (name) { ... })(x)`, `((name) => ...)(x)`);
- called through `load.call(thisArg, x)`, `load.apply(thisArg, [x])` or a bound copy
  (`const read = load.bind(null, dir); read(x)`, with the bound arguments in front);
- passed by name to an array method or to `then`: `names.forEach(load)`, `[x].map(load)`,
  `promise.then(load)`. The elements (or the settled value) fill its first parameter;
- a function property of an object literal held in a `const` (`files.load(x)`), a static method
  (`Files.load(x)`), or a method of the class around the call (`this.load(x)`).

Arguments are read by position. An array literal spread in place keeps the positions
(`load(...[x])`); after a spread of unknown length (`load(...args, x)`, `load.apply(null, args)`),
any later argument may fill any later parameter, so each is checked.

A helper that hands its parameter on to another local function that passes it to an fs path is
followed too, through as many functions as the file has. Functions that call each other are read
again until nothing new is found, so a cycle hides nothing. A name is followed through any number
of other names. A check in any of them before the value moves on ends the chain.

```ts bad
import fs from 'node:fs';

function load(name) {
  return fs.readFileSync('/srv/files/' + name, 'utf8');
}

function loadText(file) {
  return load(file).trim();
}

export function read(req, res) {
  res.send(loadText(req.query.file));
}
```

Not followed: a method of another object (`new Files().load(x)`, `store.load(x)` on an instance,
an injected service), a function that comes from an import, a parameter or a property written
later, and a helper that takes the callback it runs (`run(x, (name) => fs.readFileSync(name))`).

```ts bad
import fs from 'node:fs';

function load(name) {
  return fs.readFileSync('/srv/files/' + name, 'utf8');
}

export function read(req, res) {
  res.send(load(req.query.file));
}
```

```ts good
import fs from 'node:fs';

const FILES = ['terms.md', 'privacy.md'];

function load(name) {
  return fs.readFileSync('/srv/files/' + name, 'utf8');
}

export function read(req, res) {
  if (!FILES.includes(req.query.file)) return res.status(404).end();
  res.send(load(req.query.file));
}
```

### Escape hatch

If a flagged site is already safe, add a comment containing `path-containment` anywhere in the
function:

```ts good
function serve(req) {
  // path-containment: base is a fixed constant and req.params.file is validated upstream
  return path.join(base, req.params.file);
}
```

## What it does not flag

Because a sanitized value is normally bound to a local first (`const safe = clean(req.x)` then
`path.join(base, safe)`), that shape is **not** a direct `req.*` argument and is never flagged.

```ts good
// sanitized into a local: not a direct req.* argument
const safe = sanitize(req.params.file);
return path.join(base, safe);
```

A `join` or `resolve` imported from any other module (lodash, a DI container) is not a path builder.

A change to a base's object that the rule does not see as one is not looked for: a write through
the array a callback gets (`ROOTS.forEach((r, i, all) => all.push('/'))`, the fourth argument of
`reduce`), a
method of the object named like a reading array method (`get`, `map`, `join`) that writes it, and a
write another script makes through the global object. A base that is what a method returns
(`cfg.getRoot()`) is judged as a call: a change to the object it is called on (`cfg.setRoot(x)`,
`mutate(cfg)`, `cfg.root = '/'`, a new `cfg.getRoot`) is not looked for, and neither is a patched
built-in (`path.join = ...`, `Object.assign(path, { join })`). A method called on a held member
is not that case: `cfg.root.trim()` reads `cfg.root`, and a change to it counts. An object reached
through more than eight plain aliases in a row (`const a1 = a0; const a2 = a1; ...`) counts as
handed on, so even a write to another key through the far end of such a chain makes the test not
count. A parameter is treated as a fixed base; a
caller that passes a request-derived directory is not followed.

A `readFile` that is not the fs module's (`storage.readFile`, a local function) is not a sink. Flow
across functions is followed through local functions of the file (see Helpers), not into another
module.

A check the rule cannot tie to the value it guards is not read, so these safe shapes are still
reported; check the value itself, inside the function or callback that uses it:

- an allowlist check on a member of a copy or of a binding that holds a request object
  (`const q = req.query; if (!ALLOWED.includes(q.name)) return`): check `req.query.name`, or bind
  the value first (`const name = q.name`);
- an array filtered before it is walked (`names.filter((n) => ALLOWED.includes(n)).forEach(...)`),
  a checked path kept in an array that is held in a binding
  (`const files = [full]; files.forEach(...)`), and a checked path read off a rest parameter
  (`[full].forEach((...args) => fs.unlinkSync(args[0]))`): a rest parameter is read as a part of
  the array, not as the element itself.

A helper that resolves the path, checks containment and returns it is not read: the result of a
call to a local function carries what its arguments carry, whatever the function checked inside.
So this safe shape is reported at the fs call:

```ts bad
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('data');

function resolveWithin(root, ...segments) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ...segments);
  if (!resolved.startsWith(resolvedRoot + path.sep)) throw new Error('outside the data directory');
  return resolved;
}

export function read(req, res) {
  res.send(fs.readFileSync(resolveWithin(ROOT, req.params.name)));
}
```

Run the test where the path is used (`const full = path.resolve(ROOT, name); if
(!full.startsWith(ROOT + path.sep)) throw ...; fs.readFileSync(full)`), or name the function whose
call reaches the fs call in `sanitizers`. That is only right when no caller hands the helper a
root the request chooses, which the option cannot check. A sanitizer imported from another module
(`sanitizePathname(filename)`) is not read either, and neither is what happens to its result
afterwards: a `replace` that turns `\` into `/` after the check can put `..` segments back.

A value stored and read back through a `Map`, `res.locals` or an object property written after
the object was made is not followed. Only positional path arguments are read: the `cwd` option of
`fs.glob`, the directory the walk starts from, is not.

Symbolic links are not modelled: a path that passes the containment test can still be a link that
points outside the base. Compare `fs.realpath` results when the directory can hold links the
requester controls. `path.posix` and `path.win32` are never read as containment or as a sanitizer
(`path.posix.basename` keeps `\`, which Windows reads as a separator). `path.extname` counts as a
sanitizer even though it can return `.`, so gluing it to another lone `.` (`'.' + extname(x)`)
can make `..`; that shape is not modelled. On Windows, Win32 trims a trailing dot or space from a
path segment, so `'.. '` passes a `..` check and then names the parent; the dot checks compare
the text as written. A regex sanitizer that admits no space avoids it.

Broader user-input sources are not tracked by default: arbitrary handler parameters, decoded JWT
or payload fields, a stored document's fields (`doc.filename`), data from a remote API
(`result.title`), a library function's own parameters, and a request value that crosses into
another module. Most published path traversal advisories have one of these shapes, not a `req.*`
member in the file that touches the disk. Proving them user-shaped needs type or dataflow analysis
this syntactic rule cannot do soundly. When you know a source, name its root object in
`requestObjects`; for example a settings object a renderer process can write:

```ts bad options={"requestObjects":["settings"]}
import { join } from 'node:path';
import { rm } from 'node:fs/promises';

export async function clearSprite(settings) {
  await rm(join(spritesDir, settings.mascotCustomSprite));
}
```

```ts good options={"requestObjects":["settings"]}
import { join, sep } from 'node:path';
import { rm } from 'node:fs/promises';

export async function clearSprite(settings) {
  const target = join(spritesDir, settings.mascotCustomSprite);
  if (!target.startsWith(spritesDir + sep)) throw new Error('outside the sprites directory');
  await rm(target);
}
```

What naming a source does, and where it stops:

- **Parameters of exported functions are not a source.** Most of them are directories and file names
  the calling code chose: naming every one as a source reports safe code in dozens of places in this
  repository's own sources. Name the one that carries user input in `requestObjects`.
- **A call between the source and the sink.** At an `fs` call the result of an unknown call is
  followed (`fs.readFileSync('/srv/' + parse(req.body.url).filepath)` is reported). A value the call
  passes to its own callback (`parse(req.body.url, (err, parsed) => ...)`) or writes into another
  argument (`fill(out, req.body.url)`) is not. A `join` or `resolve` that reaches no `fs` call is
  judged on the value as it is moved, so an unknown call ends the flow there. A helper is still
  followed when it is in the same file (a function declaration or a `const`), is not `async` or a
  generator, takes plain parameter names, and its whole body returns the argument, such as
  `(x) => x`. One that does anything first is not.
- **A value handed to the code on an object**, such as the input of an action handler: take the value
  out and name it.

```ts bad options={"requestObjects":["repoUrl"],"sanitizers":["resolveSafeChildPath"]}
import fs from 'node:fs';

export async function handler(ctx) {
  const { repoUrl } = ctx.input;
  await fs.promises.mkdir(`${ctx.workspacePath}/${parseGitUrl(repoUrl).filepath}`);
}
```

```ts good options={"requestObjects":["repoUrl"],"sanitizers":["resolveSafeChildPath"]}
import fs from 'node:fs';

export async function handler(ctx) {
  const { repoUrl } = ctx.input;
  await fs.promises.mkdir(resolveSafeChildPath(ctx.workspacePath, parseGitUrl(repoUrl).filepath));
}
```

- **A name covers every member of its object.** `requestObjects: ['ctx']` also reports
  `${ctx.workspacePath}/docs`, although the handler's host chose that directory. A dotted name such as
  `'ctx.input'` matches nothing.
- **A value that crosses modules.** This rule reads one file. Name the parameter in the module that
  owns the sink, or check the value there.

A check on a raw request value stops counting once other code receives the value. A query, body or
cookie value may be an array (`?name[]=a`), which the code that receives it can change after the
check ran. This covers a `const` taken as it is from `req.query`, `req.body` or `req.cookies` (also
`ctx.request.body` or `await request.json()`), then passed to a call before the path is built: `logger.info(x)`,
`db.find({ x })`, an imported `isSafe(x)`, or the same through a `const` object or array that holds
it. Test `typeof x === 'string'` in the check, or take `String(...)` of the value: a string cannot
change. The test has to be written on the name itself, in the condition: a loose `x == 'a'` proves
nothing, since an array can pass it. Some calls only read the value: `console.log(x)`, `fetch(x)`,
`String(x)` and `Number(x)` written with the bare global name (not `globalThis.fetch(x)` or
an imported `fetch`), literal regexes, and functions called on an import of `node:path` or on a
`const` bound to `require('path')`.
A few things are not followed, so the check still counts there: a function declaration (without
overloads) or `const` function of the same file called by its name, a value nested deeper in an
argument, one copied to another name first, and a call written inside another function or callback
(`db.$transaction(async (tx) => tx.log.create({ x }))`, `items.forEach(() => save(x))`), unless that
same function holds the check or builds the path directly.
Other calls count when the rule cannot tell that they only read, also a method or class of the same
file and an earlier use in an `fs` call.
So does a call in a branch that leaves, unless that branch is an arm of an `if`, a `case` or a
`catch` block whose last statement is itself a `return`, `throw`, `break` or `continue`. A `try` or
`finally` block and a loop body that end that way still count:
`try { return res.send(await cache.get(x)); } catch {}`.

For `node:path`, the call has to be made on the import, or on a `const` bound to `require('path')`:
`path.join`, `path.posix.join`, or `join` from `import { join }` or `const { join } = require('path')`.
Any other spelling counts as a call that receives the value, so a second join with the same name
reports: a `var` or `let` binding (`var path = require('path')`), a function or namespace taken from
`path` by another `const` (`const { join } = path`), an inline `require('path').join`,
`await import('node:path')`, and TypeScript's `import path = require('path')`.

```ts bad
import fs from 'node:fs';
import path from 'node:path';

export function handler(req, res) {
  const name = req.query.name;
  // `logger.info` receives name, which may be an array
  if (!/^[a-z]+$/.test(name)) return res.status(400).end();
  logger.info(name);
  res.send(fs.readFileSync(path.join('/srv/files', name)));
}
```

```ts good
import fs from 'node:fs';
import path from 'node:path';

export function handler(req, res) {
  const name = req.query.name;
  // a string cannot change after the check
  if (typeof name !== 'string' || !/^[a-z]+$/.test(name)) return res.status(400).end();
  logger.info(name);
  res.send(fs.readFileSync(path.join('/srv/files', name)));
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `requestObjects` | `string[]` | `['req', 'request']` | Root object names treated as request-shaped input. |
| `containmentGuards` | `string[]` | `[]` | Names of project helpers that verify containment; a call to one that takes the joined value counts as a test. |
| `sanitizers` | `string[]` | `[]` | Callees (source text) whose result is a safe file name (never `.` or `..`, no separator), so request input passed through one does not reach an fs path. |

```js
'noctcore-security/require-path-containment': [
  'error',
  { requestObjects: ['req', 'request', 'repoUrl'], containmentGuards: ['assertInside'], sanitizers: ['toSafeName'] },
]
```

## When not to use it

This is a **high-false-positive family**, which is why it is omitted from the `recommended` preset.
Enable it explicitly at `error` once you have confirmed your codebase's `req.*`-into-`path` and
`req.*`-into-`fs` call sites are worth auditing; scope it with `files` to the directories you are
ready to fix.
