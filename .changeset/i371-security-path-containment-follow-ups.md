---
'@noctcore/eslint-plugin-security': patch
---

`require-path-containment`, follow-ups to the containment matcher (shared with `electron/no-renderer-setting-to-fs` through `@noctcore/eslint-utils`):

- Inline `path.relative(base, full)` refusals pair up only when the base cannot differ from one call to the next. A name converted on the way (`` `${o}` ``, `BASE + o`) has to hold a primitive (a `const` initialised to a string, a number, a template, an operator result, `String(x)`, `process.cwd()`, `__dirname` or a `path` function result); a `const` object whose `toString` returns another base on each call no longer counts as a stable base, and neither does a parameter, an import or a call result inside a template. A name handed to `path.relative` as it is still pairs.
- A global base written through the global object (`globalThis.BASE = x`, `window[key] = x`, `Object.assign(globalThis, o)`, a `this.BASE = x` outside a class) counts as written, also for a `var` at the top of a script. A binding declared twice counts as written.
- A root or base that confines nothing is also recognised when it is built from parts: `path.join()` (which is `'.'`), `` `${process.cwd()}` ``, `process.cwd() + '/'`, `'' + process.cwd()`, `''.concat(process.cwd())`, `` `${'/'}` `` as a `sendFile` / `download` root, and the same plus `path.resolve('.')`, `path.normalize('.')`, `path.join(process.cwd())` and `'./'` as the base of a `startsWith` or `path.relative` test. Weak parts that add up to `..` are called weak too, which only adds a report.
- A `let` base written only after the test is read through its initializer, so `let base = '/'` is refused as a base even when it is assigned again later.

Reports removed: a write to a base binding that can only run after the test no longer makes the rule report. `let b = BASE; if (path.relative(b, full) === '..' || path.relative(b, full).startsWith('..' + path.sep) || path.isAbsolute(path.relative(b, full))) return; fs.readFileSync(full); b = 'x';` was reported because `b` is written somewhere; it is accepted now. The write has to be in the same function as the test and not in a closure, after the test in the source, with no loop around both, and `b` has to be declared in that function. A write before or inside the test, in a closure, in a loop that holds the test, or to a binding declared outside the function is still reported.
