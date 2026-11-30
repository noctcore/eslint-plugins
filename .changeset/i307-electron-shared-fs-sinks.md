---
'@noctcore/eslint-plugin-electron': patch
---

`no-renderer-setting-to-fs` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `llm/no-llm-output-to-sink` share, so a renderer-writable setting reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). `chown`, `lchown` and `lchmod` act on a directory, so `path.basename` does not contain a value that reaches them, as for `chmod`. One exception keeps the usual symbolic link check quiet: a `realpath` call whose result is kept in a `const` and tested for containment against a base the renderer cannot write is not reported; a `realpath` whose result is not tested is. No report is removed.
