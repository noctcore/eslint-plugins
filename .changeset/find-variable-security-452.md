---
'@noctcore/eslint-utils': patch
'@noctcore/eslint-plugin-security': patch
---

Resolve names through the indexed `findVariable` in the path containment proofs and the security rules, so files with many top-level handlers stay near-linear.

Every `ASTUtils.findVariable` call in `@noctcore/eslint-utils` and `@noctcore/eslint-plugin-security` now goes through the shared lookup, which returns the same variable for every input. `require-path-containment` also reads what a binding was filled from once per binding instead of once per read. No rule reports anything new or anything less.
