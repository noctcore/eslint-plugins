---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` no longer crashes on two constants that are declared from each other.

`const b = c; const c = b; res.redirect(b);` stopped ESLint with "Maximum call stack size exceeded". It is reported now.

Docs: /rules/security/no-user-controlled-redirect/
