---
'@noctcore/eslint-plugin-prisma': minor
---

Add `cas-where-must-pin-observed-state`, which flags a single-row `updateMany` compare-and-swap that pins a state field to a set of from-states instead of the state the code read.

Docs: /rules/prisma/cas-where-must-pin-observed-state/

At READ COMMITTED a blocked update re-checks its where against the row another writer committed, so `state: { in: FROM_STATES }` lets a transition land on a state it was never decided against. The rule reports an `updateMany` or `updateManyAndReturn` that pins one row by a `keyFields` entry and a field listed in `fields` to `{ in: X }`, where X is not a value read in the same function, unless the where also pins a `versionFields` entry. Sweeps that pin no single row, sets built from values the function read, and unique `update` calls are left alone.

The rule is opt-in, needs options and is inert until `fields` is set: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.
