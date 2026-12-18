---
'@noctcore/eslint-plugin-contracts': minor
---

Add opt-in `require-explicit-locale` and `no-checksum-weights-outside-module`: no locale on `toLocale*String`, `Intl` and `localeCompare`, and a copied identifier checksum weight vector.

`require-explicit-locale` flags `toLocaleString()`, `toLocaleDateString()`, `toLocaleTimeString()`, the `Intl` constructors that take a locale and `localeCompare()` called with no locale, `undefined` or `void 0`. An immediate `.resolvedOptions()` read and a shadowed `Intl` are left alone. A string, a variable or a spread counts as a decision and is left alone, as are test, story and `__tests__` files (`allowIn`). `no-checksum-weights-outside-module` flags an array literal of numbers equal to a configured weight vector (PESEL, NIP and REGON by default, replaced by `vectors`) outside `allowIn`.

Behaviour change: none for a project that spreads `recommended` or `strict`; both rules are off until you enable them.

Docs: /rules/contracts/require-explicit-locale/
