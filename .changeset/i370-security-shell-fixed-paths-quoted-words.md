---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` stops reporting two kinds of text that hold nothing from the request, on every runner.

`path.join(...)` whose every argument is fixed text (a literal or an in-file `const` string) is read as the text it gives, once as POSIX joins it and once as Windows does, so `'ls ' + path.join(SAFE_DIR, 'x')` is quiet under `exec` and under `sh -c` (both reported it). The joined text is read like written text: `path.join('/usr/bin', 'sudo')` makes the next value a program. `path` must be the `path` or `node:path` module, bound by an import or a `require` and used only to read its members (or `join` imported by name). A runtime argument, a spread, `path.posix.join`, `path.resolve`, a `path` that is a parameter, another module or written to keep the report.

`quote([a, b])` from the `shell-quote` package (an inline array, no spread) is read as its words with a space between them, as if they were not quoted. The quoting is not counted as a proof, since it leaves a leading `-` alone and `cmd.exe` does not read it, so ``exec(`curl ${quote([url])}`)`` is still reported. What goes away is a report on words whose parts are all proven without the quoting (`` `rsync ${quote([`host:${target}`])}` `` after a regex check on `target`) or fixed (`quote(['-la', '/srv'])`): reading the words unquoted is never less strict than what the shell sees.
