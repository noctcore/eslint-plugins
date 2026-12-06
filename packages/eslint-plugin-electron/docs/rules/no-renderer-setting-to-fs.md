# `noctcore-electron/no-renderer-setting-to-fs`

> A path the renderer can write into the settings store does not reach `fs` or `shell.openPath` unchecked.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · ⚙️ Needs options (see Options) · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Settings that the renderer can change through IPC are renderer input, even when the main process
reads them back much later and from another file. A custom avatar, a background image or an export
folder kept as a path in such a setting, and later handed to `fs.readFile` or `shell.openPath`
without a containment check, lets any frame that can reach the settings channel read, overwrite or
open any file the app can:

```ts bad filename=src/main/avatar.ts options={"sources":[{"object":"store","method":"get"}]}
import fs from 'node:fs/promises';
import { ipcMain } from 'electron';

ipcMain.handle('avatar:load', async () => {
  const file = store.get('customAvatarPath');
  return fs.readFile(file);
});
```

Resolve the path under the directory it belongs to and check that the result is still inside it:

```ts good filename=src/main/avatar.ts options={"sources":[{"object":"store","method":"get"}]}
import fs from 'node:fs/promises';
import path from 'node:path';
import { ipcMain } from 'electron';

ipcMain.handle('avatar:load', async () => {
  const file = store.get('customAvatarPath');
  const full = path.resolve(AVATAR_DIR, file);
  if (!full.startsWith(AVATAR_DIR + path.sep)) throw new Error('Avatar outside its folder');
  return fs.readFile(full);
});
```

`security/require-path-containment` does not see this: its source is a request object passed
straight into `path.join`, and here the value comes out of a store call.

## What it flags

In one function, a value returned by a call listed in `sources` that reaches:

- the path argument of every `fs` function that takes a path (`readFile`, `writeFile`,
  `createReadStream`, `readdir`, `stat`, `exists`, `unlink`, `rm`, `chmod`, `chown`, `utimes`,
  `readlink`, `realpath`, `mkdtemp`, `statfs`, `openAsBlob`, `watch`, `glob` and the rest, in
  callback, sync and promise forms), both paths of `copyFile`, `cp`, `rename`, `link` and
  `symlink`. `fs`, `node:fs`, `fs/promises` and Electron's `original-fs` count, imported or
  required under any name, `fs.promises` and named imports included. The list is one table shared
  with `security/require-path-containment` and `llm/no-llm-output-to-sink`; a function that takes a
  file descriptor (`read`, `fstat`, `close`) is not in it. The report says "the prefix argument"
  for `mkdtemp` and "the pattern argument" for `glob`; the `cwd` option of `glob` is not read;
- `shell.openPath`, `shell.showItemInFolder` and `shell.trashItem` from `electron`.

The value is followed through `const` bindings, destructuring, member reads, template literals,
`+`, `??` and `||`, `await`, `String(...)`, `.trim()`, and `path.join`, `path.resolve` and
`path.normalize`. Every tainted operand is followed: a containment check on one setting does not
cover a second setting joined or concatenated onto it.

```ts bad filename=src/main/theme.ts options={"sources":[{"object":"store","method":"get","keys":["theme.*"]}]}
import fs from 'node:fs';
import path from 'node:path';

export function loadBackground(): Buffer {
  const image = store.get('theme.backgroundImage');
  return fs.readFileSync(path.join(THEMES_DIR, `${image}.png`));
}
```

A `{ function }` source is a loader that returns the whole settings object; every property read
off it is a setting:

```ts bad filename=src/main/export.ts options={"sources":[{"function":"loadSettings"}]}
import { shell } from 'electron';

export function revealExport(): void {
  const { exportDir } = loadSettings();
  void shell.openPath(exportDir);
}
```

A `{ function, returns: 'value' }` source is a getter whose return value is the setting itself;
`keys` match its first argument:

```ts bad filename=src/main/export.ts options={"sources":[{"function":"getSetting","returns":"value"}]}
import fs from 'node:fs';

export function readLastExport(): Buffer {
  return fs.readFileSync(getSetting('lastExportFile'));
}
```

`path.basename` keeps a value inside the base only for a sink that acts on a file. For a sink that
removes, lists, copies, moves, changes the mode or owner of, links to, trashes or opens a directory
(`rm`, `rmdir`, `readdir`, `opendir`, `cp`, `rename`, `chmod`, `lchmod`, `chown`, `lchown`,
`symlink`, `shell.trashItem`, `shell.openPath`, in every form) it is not containment: `path.basename('..')` is
`'..'`, and `''` or `'.'` joined under the base is the base itself, so the setting can still name
the parent folder or the whole base:

```ts bad filename=src/main/cache.ts options={"sources":[{"object":"store","method":"get"}]}
import fs from 'node:fs';
import path from 'node:path';

export function clearProfileCache(): void {
  fs.rmSync(path.join(CACHE_DIR, path.basename(store.get('profile'))), { recursive: true });
}
```

A test of the raw setting (`file.startsWith('.')`) is not a containment check, and neither is a
check that comes after the call.

## What it does not flag

- A path built from the setting and tested for containment in the same function, when the result of
  the test decides whether the sink runs: an `if` before it that returns or throws when the path is
  outside, or an `if`, `?:`, `&&` or `||` around it. The tests are the ones
  `security/require-path-containment` accepts, on the `path.join` / `path.resolve` result:
  `full.startsWith(base + path.sep)` (the base must end in a separator, or `/srv/app-evil` passes
  a test for `/srv/app`), or a `path.relative(base, full)` result refused both when it climbs
  (`rel.startsWith('..')`) and when it is absolute (`path.isAbsolute(rel)`), every refusal on the
  same result: one binding, or inline `path.relative(...)` calls with the same arguments that
  cannot differ from one call to the next. They read no member and call nothing, name no binding
  that may be written in between (only a write in a later statement of the block that holds the
  test's statement, in the same function, outside any closure or loop, does not count) and no
  global the file writes, also through `globalThis`, and a name
  converted on the way (`` `${base}/sub` ``) has to hold a primitive: an object's `toString` may
  answer differently each time. A test whose result is ignored, one that guards another statement,
  one in a nested function, and one against a base every path is under (`'/'`, `path.sep`,
  `process.cwd()`, `path.join()`, or a template, a `+` or a `path.resolve` of such parts only)
  do not count. A base a setting reaches is not a fixed directory either: `path.dirname(setting)`,
  `setting.slice(...)`, a `const` that holds one of those, or a destructured copy
  (`const [b] = [path.dirname(setting)]`, `const { b } = { b: path.dirname(setting) }`, and
  `const [b] = [a]` when `a` was set to the setting). The same for `await path.dirname(setting)`,
  a tagged template (`` String.raw`${setting}` ``), `new URL(setting).pathname`, and a local
  helper that returns one (`const baseOf = () => path.dirname(setting)`, then `baseOf()`). A
  shape the walk does not handle still counts when a name inside it is reached by the setting or
  cannot be resolved. A destructuring whose initializer is missing is not a fixed base. A `let`
  written by a write that can still run before the test (`let b = BASE; b = setting`, or `b = '/'`)
  is not a base, including when `path.relative` is stored in a `const` before the refusals, and
  neither is a `let` or `var` beside a direct `eval` or a `with`, even with no assignment. A
  parameter is treated as a fixed base; a caller that passes a setting-derived directory is not
  followed. A `for...of` or `for...in` variable is the collection it walks
  (`for (const root of [BASE, store.get('extraDir')])`, `for (const b of [path.dirname(out)])`).
  A base read as a member (`cfg.root`, the elements a `for...of` walks) is not a base when that
  member can change before the test: a write to it, above or under it, or under a key that is
  not fixed (`cfg.root = '/'`, `cfg[k] = x`), the same through another name for the object
  (`const p = cfg; p.root = '/'`, which counts even after the test when the object is made
  outside the function), a method that may write it (`ROOTS.push('/')`, also on an import of a
  local module: `cfg.reset()`), and the object handed to a call or a tagged template
  (`mutate(cfg)`, `Object.assign(cfg, o)`, `logger.info(cfg)`). A write to another fixed key
  (`cfg.hits++`), a method of a Node built-in module, and a reading call (`JSON.stringify`,
  `structuredClone`, `console`, `util.inspect`) do not count. A broad value read through a literal is not a base either:
  `const o = { c: '/' }` then `o.c`, `const [b] = ['/']`, a default that may apply
  (`const [b = '/'] = [maybe()]`), and `const ROOTS = [BASE, '/']` walked by a `for...of`.
- A `realpath` call whose result is kept in a `const` and tested for containment against a base
  the renderer cannot write (`const real = fs.realpathSync(full); if (!real.startsWith(BASE + path.sep)) throw ...`):
  that call is how a path is checked against symbolic links, not a use of it. The test has to
  decide something (an `if` that returns or throws, as a statement of the same block after the
  call, or an `if`, `?:`, `&&` or `||` around a later read of the result). Every use of the result has to be a read the test guards, a read the test itself makes (`real.startsWith(...)`, `path.relative(base, real)`), or text in the message of the error thrown for a path outside (`throw new Error(`${real} escapes`)`); a use before the guard, in the branch that exits (`fs.rmSync(path.dirname(real))`, `console.error(real)`), or in another function fails it, and the call is reported. So a `realpath` whose result is not tested is flagged. The base
  has to be fixed text the author wrote, read through its bindings. A fixed base is an allow-list: a string literal, a template, a `+`, a `?:`, `||`, `&&` or `??` of fixed parts, `process.cwd()`, `process.env.NAME` (under a fixed name, in a file that never writes, deletes or hands on a member of `process.env` or `process`), `__dirname`, `__filename`, `import.meta.dirname`, `path.sep`, `String(x)` and a function known to return a string whose callee is bound to the real module (`path.join`, `os.tmpdir`, `fileURLToPath`, Electron's `app.getPath`) with fixed arguments, a binding another module exports, read as it is (`import { ROOT } from './config'`, a default import, `const { ROOT } = require('./config')` at the top of the file with the global `require`; what that module puts in it is out of scope for this rule), a name whose one declaration is a plain `const` name (not a pattern) with a fixed initializer, and a member under a fixed key of a `const` object or array literal that is only ever read by member and writes that key once with a fixed value. Everything else is not fixed, and the `realpath` call is reported: a call of a local function, a class member, `this.x`, a global, a parameter, a member of an import (`ROOT.uploads`), a namespace import, a `let`, any other destructured binding (its default may be anything), and a holder that is exported, written (`cfg.root = x`, `b[0] = x`, `b.push(x)`), handed to a call (`Object.assign(cfg, o)`) or spread.
- A call to a function in `sanitizers` that takes a binding the setting went through, before the
  sink (`assertInside(base, file)`).
- `path.basename(value)` reaching a sink that acts on a file (`readFile`, `writeFile`, `stat`,
  `unlink`, ...): it strips the directories, so what is left names an entry of the directory you
  join it to. `..`, `.` or an empty name there points at a directory, which a file read or write
  refuses. Directory sinks are flagged, as shown above.
- An allowlist check, when you add `includes` to `sanitizers`: `ALLOWED.includes(name)` before the
  sink, with `name` a binding the setting went through.
- Any other call between the source and the sink. A helper that returns a checked path
  (`resolveInside(base, file)`) is already silent without being listed; so is
  `decodeURIComponent(file)` or `file.replace(...)`, which is a known blind spot.
- A `let`, a function parameter, a binding declared in another function or at module level, and an
  object property written after the object was made. The rule follows one function only, so a
  value read in one function and passed to another is not followed. For an ordinary containment
  check, a parameter is treated as a fixed base; a caller that passes a setting-derived directory
  is not followed.
- A change to a base's object the rule does not see as one: a write through the array a callback
  gets (`ROOTS.forEach((r, i, all) => all.push('/'))`, `reduce`), and a method of the
  object named like a reading array method (`get`, `map`, `join`) that writes it. A base that is
  what a method returns (`cfg.getRoot()`) is judged as a call: a change to the object it is called
  on (`cfg.setRoot(x)`, `mutate(cfg)`, `cfg.root = '/'`) is not looked for. A method called on a
  held member is not that case: `cfg.root.trim()` reads `cfg.root`. An object reached through more
  than eight plain aliases in a row counts as handed on, so a write to any key through the far end
  of such a chain makes the test not count.
- A store, loader or key that is not configured, and with `keys` set, a key the rule cannot read
  as a string (`store.get(key)`).

```ts good filename=src/main/theme.ts options={"sources":[{"object":"store","method":"get","keys":["theme.*"]}]}
import fs from 'node:fs';
import path from 'node:path';

export function loadBackground(): Buffer {
  const image = path.basename(store.get('theme.backgroundImage'));
  return fs.readFileSync(path.join(THEMES_DIR, `${image}.png`));
}
```

```ts good filename=src/main/export.ts options={"sources":[{"function":"loadSettings"}],"sanitizers":["assertInside"]} reconfigured
import { shell } from 'electron';

export function revealExport(): void {
  const { exportDir } = loadSettings();
  assertInside(app.getPath('documents'), exportDir);
  void shell.openPath(exportDir);
}
```

The rule does not know which process a file runs in. Scope it to main-process files with your
flat config's `files`, as the other rules in this plugin are.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `sources` | array of `{ object, method, keys? }` or `{ function, returns?, keys? }` | `[]` | Calls whose result the renderer can write. `{ object: 'store', method: 'get' }` matches `store.get(...)`, `this.store.get(...)` and `store['get'](...)`; `{ function: 'loadSettings' }` matches `loadSettings()` and `this.loadSettings()` and treats every property of the result as a setting. Empty, the rule reports nothing. |
| `sources[].returns` | `'object'` or `'value'` | `'object'` | For a `{ function }` source: `'object'` is a loader that returns the settings object, `'value'` a getter (`getSetting('key')`) that returns one setting. |
| `sources[].keys` | `string[]` (globs) | unset | Only these keys count: the first argument of a store call or getter, the property read off a loader's object. `*` matches any run of characters except `/`, so `theme.*` matches every key under `theme`. |
| `sanitizers` | `string[]` | `[]` | Functions that check a path stays inside its base and throw or return false otherwise. A call to one that takes a binding of the chain, before the sink, ends it. Add `includes` to accept an allowlist check such as `ALLOWED.includes(name)`. |
| `allowIn` | `string[]` (globs) | `[]` | Files the rule skips, matched against the absolute path and the path relative to the working directory or workspace root. |

```js
'noctcore-electron/no-renderer-setting-to-fs': ['error', {
  sources: [
    { object: 'store', method: 'get', keys: ['customAvatarPath', 'theme.*', 'exportDir'] },
    { function: 'loadSettings' },
    { function: 'getSetting', returns: 'value', keys: ['paths.*'] },
  ],
  sanitizers: ['assertInside', 'includes'],
}]
```

List only the stores and keys the renderer can write. A key the main process alone sets is not
renderer input, and listing it reports paths that are safe.

## When not to use it

An app whose renderer cannot write settings, or whose settings hold no paths, gains nothing. An app
that already routes every settings path through one checked resolver can keep it off, or list the
resolver's callers in `allowIn`.

## Related

- [`security/require-path-containment`](https://noctcore.github.io/eslint-plugins/rules/security/require-path-containment/):
  the same containment check for request input in a server.
- [`ipc-handler-validates-sender`](https://noctcore.github.io/eslint-plugins/rules/electron/ipc-handler-validates-sender/):
  checks who may send on the settings channel in the first place.
