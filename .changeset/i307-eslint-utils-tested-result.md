---
'@noctcore/eslint-utils': minor
---

New `isContainmentTestedResult(call, context)` in the `pathContainment` helpers: true when the result of a call (a `realpath`) is kept in a `const` of its own and a containment test of that binding decides something, either a later read of it that runs only when the test passed or an `if` after the call, in the same function, that exits when the result is outside the base. The rules that read `realpath` as an fs sink use it to tell the call that checks a path against symbolic links from a use of the path. A result held in a `let`, destructured, built on (`realpath(p) + tail`) or tested only in another function gives false. The fs table also has a row for `mkdtempDisposable` (`fs.mkdtempDisposableSync`, `fsPromises.mkdtempDisposable`).
