---
'@noctcore/eslint-plugin-code-quality': patch
---

`prefer-early-return` no longer crashes on a class method without a body.

With `@babel/eslint-parser` and TypeScript syntax, the rule threw on a method that is abstract, overloaded or in a `declare class`, which stopped the whole ESLint run. Files that ESLint could lint before give the same reports.
