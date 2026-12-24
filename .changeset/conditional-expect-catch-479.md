---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-conditional-expect` now reports only an `expect` in a `catch` clause by default.

Behaviour change: an `expect` in an `if`, a `switch` case, a ternary or a `&&` / `||` / `??` branch is no longer reported. Most such branches cannot skip a check: they narrow a type after its condition was asserted, assert on both arms or filter a table on purpose. A branch behind a value nothing asserted can, and it is quiet too. A `catch` is quiet as well when its `try` runs straight to `expect.unreachable()` or another certain failure and it first requires your own error class, one the file imports or declares. To report all of these again: `'noctcore-code-quality/no-conditional-expect': ['error', { checkBranches: true }]`.

Docs: /rules/code-quality/no-conditional-expect/
