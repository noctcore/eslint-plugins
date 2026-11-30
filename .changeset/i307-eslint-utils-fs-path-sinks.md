---
'@noctcore/eslint-utils': minor
---

New `fsPathSinks` table, shared by the rules that follow a value into an `fs` path: `fsPathSink(name)` returns the row for an fs function name (`readFile`, `rmSync`, `rename`) or null when the function takes no path, with the indexes of its path arguments (`paths`), whether it acts on a directory as well as a file (`directory`), the operation it belongs to and the forms Node has under that name (`callback`, `sync`, `promises`). `FS_PATH_SINKS` is the whole table, `FS_MODULE_SPECIFIERS` lists the module specifiers the functions come from (`fs`, `node:fs`, `original-fs`, `fs/promises`, `node:fs/promises`) with the namespace each one is, and `FS_PROMISES_MEMBER` names `fs.promises`. Also exported: the `FsPathSink` and `FsForm` types. A lookup is by name alone: the forms are listed for reference, not checked against the namespace a call uses.
