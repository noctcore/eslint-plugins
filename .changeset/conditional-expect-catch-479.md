---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-conditional-expect` moved from `recommended` to `strict`, and reports only an `expect` in a `catch` clause by default.

Behaviour change: `recommended` and the `tests` preset no longer report it; spread `strict`, or set `'noctcore-code-quality/no-conditional-expect': 'error'`, to keep it; with the `tests` preset, add it to the entry that has its `files`: `{ ...codeQuality.configs.tests, rules: { ...codeQuality.configs.tests.rules, 'noctcore-code-quality/no-conditional-expect': 'error' } }`. Where the rule is on, an `expect` in an `if`, a `switch` case, a ternary or a `&&` / `||` / `??` branch is no longer reported. Most such branches cannot skip a check: they narrow a type after its condition was asserted, assert on both arms or filter a table on purpose. A branch behind a value nothing asserted can, and it is quiet too. A `catch` is quiet as well when it cannot be skipped: its `try` runs straight to a `throw`, a certain failure such as `expect.unreachable()` or a last assertion (an awaited one for `.resolves`, `.rejects`, `.eventually` or a chai-as-promised ending such as `.rejectedWith`), and the `catch` compares something of the caught error with a value or requires your own error class. To report all of these again: `'noctcore-code-quality/no-conditional-expect': ['error', { checkBranches: true }]`.

Docs: /rules/code-quality/no-conditional-expect/
