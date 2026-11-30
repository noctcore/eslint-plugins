---
'@noctcore/eslint-plugin-llm': patch
---

`no-llm-output-to-sink` reads its fs functions from the table in `@noctcore/eslint-utils` that `security/require-path-containment` and `electron/no-renderer-setting-to-fs` share, so model output reaching a path argument is reported for more functions: `chown`, `lchown`, `lchmod`, `utimes`, `lutimes`, `exists`, `readlink`, `realpath`, `mkdtemp`, `mkdtempDisposable`, `statfs`, `openAsBlob`, `glob`, `watch`, `watchFile` and `unwatchFile` (with their `Sync` and promise forms where Node has them). Electron's `original-fs` counts as `fs`. One exception keeps the usual symbolic link check quiet: a `realpath` call whose result is kept in a `const` and tested for containment against a base the model did not write (`if (!real.startsWith(base + path.sep)) throw ...`, or a `path.relative` result refused when it climbs and when it is absolute) is not reported; a `realpath` whose result is not tested is. No report is removed.
