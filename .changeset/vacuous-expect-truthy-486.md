---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-vacuous-expect` no longer reports a sole `toBeTruthy` or `toBeFalsy`, or a `typeof` check beside a stronger one.

Behaviour change: `weakMatchers` now defaults to `['toBeDefined', 'not.toBeUndefined']`, and `expect(typeof x)` is quiet when the same test pins `x` with another assertion. To report both again: `'noctcore-code-quality/no-vacuous-expect': ['error', { weakMatchers: ['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'not.toBeUndefined'], strictTypeof: true }]`.

Docs: /rules/code-quality/no-vacuous-expect/
