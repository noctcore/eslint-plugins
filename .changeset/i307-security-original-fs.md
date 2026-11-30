---
'@noctcore/eslint-plugin-security': patch
---

`require-path-containment` reads its fs functions from the table in `@noctcore/eslint-utils` that `llm/no-llm-output-to-sink` and `electron/no-renderer-setting-to-fs` now share. Two things are new for this rule, both more reports: Electron's `original-fs` is an fs module (`import ofs from 'original-fs'; ofs.readFileSync(req.query.p)`, with `require`, named imports and `.promises` like the others), and `fs.mkdtempDisposableSync` / `fsPromises.mkdtempDisposable` are path sinks. No report is removed.
