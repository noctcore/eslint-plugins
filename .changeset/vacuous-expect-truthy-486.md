---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-vacuous-expect` moved from `recommended` to `strict`, and skips a sole truthy check and a backed `typeof` check.

Behaviour change: `recommended` and `tests` no longer report it. Spread `strict`, or set `'noctcore-code-quality/no-vacuous-expect': 'error'`, to keep it.

Where the rule is on, it no longer reports a sole `toBeTruthy` or `toBeFalsy`: `weakMatchers` now defaults to `['toBeDefined', 'not.toBeUndefined']`, and `expect(typeof x)` is quiet when the same test pins `x` with another assertion. To report both again: `'noctcore-code-quality/no-vacuous-expect': ['error', { weakMatchers: ['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'not.toBeUndefined'], strictTypeof: true }]`.

Docs: /rules/code-quality/no-vacuous-expect/
