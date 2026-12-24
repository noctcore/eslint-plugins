---
'@noctcore/eslint-plugin-code-quality': patch
---

`no-focused-tests` no longer reports a `fit` or `fdescribe` that is a function of your own.

The call is reported when the name is a global or comes from a test runner, not when the file declares it or imports it from another module. `.only` on an `it`, `test` or `describe` that is a parameter, function or class of the file is quiet too.

Behaviour change: a focused test called through a module of your own that re-exports `fit` or `fdescribe` is missed, and no option brings it back.

Docs: /rules/code-quality/no-focused-tests/
