---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-process-exit` allows exits in entry files, in code that runs as a module loads, and in `cli.*` files.

An entry file exports nothing and has a shebang, a `process.on` or `process.once` registered on load, or a call on load of a function it declares. In other files an exit is allowed in top-level statements, in a top-level `async` IIFE and in a `.then` or `.catch` callback on a call made on load. Exits in exported functions, class methods and factories are still reported.

Behaviour change: a bare top-level `process.exit()` in a module with exports is quiet, and `**/cli.{ts,js,mjs,cjs,cts,mts}` joins the default `allowIn`. There is no option that reports load-time exits again. To check `cli` files, set `allowIn` to the defaults you want without that glob.
