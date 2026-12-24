---
'@noctcore/eslint-plugin-contracts': minor
---

`require-error-cause` moved from `recommended` to `strict`, and accepts a caught error handed on another way or listed in an `AggregateError`.

Behaviour change: `recommended` no longer reports a thrown error that drops the caught one, because one file cannot tell a lost error from a failure restated on purpose. Spread `strict`, or set `'noctcore-contracts/require-error-cause': 'error'`, to keep it.

Docs: /rules/contracts/require-error-cause/

Where the rule is on, `new StorageError({ err })`, `new ConflictError(err)` and `new AggregateError([err], 'x')` are no longer reported. The rule cannot see into your class, so list one that drops the value in `autofixConstructors` to require `cause` again. Built-in errors and `err.message` are judged as before.
