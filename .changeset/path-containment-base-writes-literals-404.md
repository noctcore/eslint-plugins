---
'@noctcore/eslint-utils': patch
'@noctcore/eslint-plugin-security': patch
'@noctcore/eslint-plugin-electron': patch
---

Recognize member writes, destructured broad literals, and named-array broad literals in path containment bases.

In `pathContainment`, a member write (`o.c = '/'`) before the test now unsettles the base, destructured literals (`const [b] = ['/']`, `const { b } = { b: '/' }`) are checked as broad bases, and `for...of` over a named array (`const ROOTS = [BASE, '/']`) checks each element for broadness. Projects using `recommended` may see new errors when a containment check relies on these patterns.
