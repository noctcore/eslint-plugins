---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-process-exit` moved from `recommended` to `strict`, and allows exits in entry files, in load-time code and in `cli.*` files.

An entry file exports nothing, does not use the name `exports`, and has a shebang, a `process.on` or `process.once` registered on load, or a call on load of a function it declares. In other files an exit is allowed in top-level statements, in a top-level `async` IIFE and in a `.then` or `.catch` callback on a call or a dynamic import made on load. Exits in exported functions, class methods and factories are still reported.

Behaviour change: `recommended` no longer reports it. Spread `strict`, or set `'noctcore-code-quality/no-process-exit': 'error'`, to keep it.

Where the rule is on, a bare top-level `process.exit()` in a module with exports is quiet, and `**/cli.{ts,js,mjs,cjs,cts,mts}` joins the default `allowIn`. There is no option that reports load-time exits again. To check `cli` files, set `allowIn` to the defaults you want without that glob.
