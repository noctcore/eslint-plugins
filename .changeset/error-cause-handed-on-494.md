---
'@noctcore/eslint-plugin-contracts': patch
---

`require-error-cause` accepts a caught error that is handed to your own error class another way, or listed in an `AggregateError`.

Behaviour change: `new StorageError({ err })`, `new ConflictError(err)` and `new AggregateError([err], 'x')` are no longer reported. The rule cannot see into your class, so list one that drops the value in `autofixConstructors` to require `cause` again. Built-in errors and `err.message` are judged as before.

Docs: /rules/contracts/require-error-cause/
