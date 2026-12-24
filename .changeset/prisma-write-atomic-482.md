---
'@noctcore/eslint-plugin-prisma': minor
---

`prisma-write-in-transaction` leaves `recommended`, and no longer reports writes that are already atomic or that cannot both run.

On open-source projects too few of its reports were problems: writes that are independent or safe to repeat read the same as writes that must commit together. It now also skips test code by default.

It accepts a function or array passed to `<prisma-like>.transaction`, also through a local `transaction` binding, writes that are all on a parameter that holds a transaction client, writes in opposite or returning branches outside loops, and a `catch` write beside one that ends its `try` block. A client parameter is one typed `Prisma.TransactionClient`, one named `tx` (unless the file hands it another client), the first of a callback given to a call whose name ends in `transaction`, or one of a local helper that only ever receives a transaction client. A write through another client on the same path as a transaction client write is still reported. It reports the second write on a path, which can be a later line than before. New options: `transactionFunctions` for wrappers with other names, and `allowIn`.

Behaviour change: `recommended` no longer checks for writes outside a transaction. With the rule on, writes on a parameter named `tx` alone are no longer reported, although a caller in another file could pass the root client, and no option restores that report. Test files and `test`, `tests`, `testing`, `__tests__` and `__mocks__` folders are no longer checked, looking only at the path below the working directory; set `allowIn: []` to check them again.

Action needed: to keep the check, add `'noctcore-prisma/prisma-write-in-transaction': 'error'` to your config.

Docs: /rules/prisma/prisma-write-in-transaction/
