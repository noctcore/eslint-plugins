---
'@noctcore/eslint-plugin-prisma': minor
---

`prisma-write-in-transaction` leaves `recommended`, and no longer reports writes that are already atomic or that cannot both run.

On open-source projects too few of its reports were problems: writes that are independent or safe to repeat read the same as writes that must commit together. It now also skips test code by default.

It accepts a function or array passed to `<prisma-like>.transaction`, also through a local `transaction` binding, writes that are all on a parameter that holds a transaction client, and, outside loops, writes in opposite or returning branches and a `catch` write beside one that ends its `try` block (not a block that declares with `using` or `await using`). A client parameter is one typed `Prisma.TransactionClient`, the first of a callback given to a call whose name ends in `transaction`, or one of a local helper that only ever receives a transaction client. A write through another client on the same path as a transaction client write is still reported. It reports the second write on a path, which can be a later line than before. New options: `transactionFunctions` for wrappers with other names, and `allowIn`.

Behaviour change: `recommended` no longer checks for writes outside a transaction. The name `tx` alone does not make a parameter a transaction client. Test files and `test`, `tests`, `testing`, `__tests__` and `__mocks__` folders are no longer checked, looking only at the path below the working directory; set `allowIn: []` to check them again.

Action needed: to keep the check, add `'noctcore-prisma/prisma-write-in-transaction': 'error'` to your config.

Docs: /rules/prisma/prisma-write-in-transaction/
