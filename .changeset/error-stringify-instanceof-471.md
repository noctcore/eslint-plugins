---
'@noctcore/eslint-plugin-contracts': patch
---

`no-error-stringify` no longer reports `toString()`, a template or `+ ''` on a parameter or never reassigned variable that `instanceof Error` has ruled out.

Docs: /rules/contracts/no-error-stringify/
