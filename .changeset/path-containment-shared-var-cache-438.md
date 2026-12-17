---
'@noctcore/eslint-utils': patch
'@noctcore/eslint-plugin-security': patch
---

Cache per-variable reference scans and root `through` write names so `require-path-containment` scales near-linearly when many handlers share a module-level binding.

The path containment proofs in `@noctcore/eslint-utils` now cache a binding's member writes and escapes per binding, with no change to results.
