---
'@noctcore/eslint-plugin-prisma': minor
---

`prisma-write-in-transaction` no longer reports writes that are already atomic or that cannot both run, and skips test code by default.

It now accepts a function or array passed to `<prisma-like>.transaction`, also through a local `transaction` binding, writes on a parameter typed `Prisma.TransactionClient` or of a local helper that only ever receives a transaction client, and writes in opposite or returning branches. It reports the second write on a path, which can be a later line than before. New options: `transactionFunctions` for wrappers with other names, and `allowIn`.

Behaviour change: test files and `test`, `tests`, `testing`, `__tests__` and `__mocks__` folders are no longer checked. Set `allowIn: []` to check them again.

Docs: /rules/prisma/prisma-write-in-transaction/
