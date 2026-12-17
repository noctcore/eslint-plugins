---
'@noctcore/eslint-utils': minor
---

Add `findVariable`, `getInnermostScope` and `variableOf`, drop-ins for the `ASTUtils` scope lookups that index each scope's children once instead of scanning them on every lookup.
