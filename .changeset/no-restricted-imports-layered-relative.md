---
'@noctcore/eslint-plugin-architecture': patch
---

`no-restricted-imports-layered` now resolves relative specifiers against the importing file.

`./../../x` and `../a/../../x` match a `../..` ban like `../../x` does, and a repo-path glob such as `packages/b/**` catches `../../b/src/index.ts` from `packages/a`. A bare package name such as `crypto` never matches a relative import like `./crypto`, and a path glob does not report an import that lands in the same folder the glob matched for the importing file (the shortest path the glob matches, so with `X/**` each child of `X` is its own folder).
