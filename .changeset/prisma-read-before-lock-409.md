---
'@noctcore/eslint-plugin-prisma': minor
---

Add `read-before-lock-in-transaction`, which flags a row read in an interactive transaction whose fields reach a write or guard before the lock.

Docs: /rules/prisma/read-before-lock-in-transaction/

Inside a `$transaction` callback (or a wrapper named in `transactionFunctions`), the rule reports a `findUnique` or `findFirst` (or a `readFunctions` helper) bound to a local when no lock comes before it (a `lockFunctions` call, or raw SQL with `FOR UPDATE`, `FOR SHARE` or `pg_advisory_xact_lock`), a non-key field of the row reaches a later write or guard (an `assert...` call or an `if` that throws), and no later write pins a version or the observed value in its where. It leaves alone existence checks, key-only reads, reads re-done under the lock, reads in nested callbacks and helpers the options do not name.

The rule is opt-in and needs options: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.
