---
'@noctcore/eslint-plugin-code-quality': patch
---

`no-focused-tests` no longer reports a `fit` or `fdescribe` that is a function of your own.

The call is reported when the name can be a runner's: a global, an import from a runner, or a value only read from somewhere else. A function the file writes, a parameter, a variable never written again that holds the result of an ordinary call and an import from another module are quiet. `.only` on an `it`, `test` or `describe` that is a function or class of the file is quiet too.

Behaviour change: a focused test called through a module of your own that re-exports `fit` or `fdescribe`, through the result of a call that hands a runner's `fit` on under another name, through a wrapper of your own named `it`, `test`, `describe` or `fit`, or through a `fit` received as a parameter, is missed, and no option brings it back.

Docs: /rules/code-quality/no-focused-tests/
