---
"@noctcore/eslint-utils": patch
"@noctcore/eslint-plugin-electron": patch
"@noctcore/eslint-plugin-security": patch
---

A containment base is judged through every write that can still run when the test does. An earlier write, a write in a branch or a closure, or another name that holds that binding no longer lets the test pass, including when `path.relative` is stored and the base was set to `/` or to another directory. What the write stores does not matter. In the electron rule, a base built from the setting (`path.dirname(setting)`, `setting.slice(...)`, a `const` that holds either) is not a fixed directory for an ordinary containment check.

Reports removed: none.
