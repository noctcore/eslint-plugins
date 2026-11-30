---
'@noctcore/eslint-plugin-electron': patch
---

`no-renderer-setting-to-fs` shares its containment matcher with `security/require-path-containment` (`@noctcore/eslint-utils`), which now reads the base of a test more strictly. More reports: inline `path.relative(base, full)` refusals no longer pair when the base is a name converted on the way that is not known to hold a primitive (`` `${o}` `` with an object whose `toString` may answer differently each time, a parameter, an import or a call result in a template), when it is a global the file writes through the global object (`globalThis.BASE = x`), or when the binding is declared twice; and a base built only from parts that confine nothing is refused (`path.join()`, `` `${process.cwd()}` ``, `process.cwd() + '/'`, `path.resolve('.')`, `'./'`), as is a `let` base whose initializer is one of those and that is only written after the test.

Reports removed: a write to a base binding that can only run after the test no longer makes the rule report: `let b = BASE; if (<the three refusals of path.relative(b, full)>) return; fs.readFileSync(full); b = 'x';` is accepted. The write has to be in the same function as the test and not in a closure, after the test in the source, with no loop around both, and `b` has to be declared in that function.
