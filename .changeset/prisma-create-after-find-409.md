---
'@noctcore/eslint-plugin-prisma': minor
---

Add `create-after-find-needs-unique-mapping`, which flags a create after a find on the same model in one function with no catch that maps the unique violation.

Docs: /rules/prisma/create-after-find-needs-unique-mapping/

Two callers can both find nothing and both create, and the loser fails with Prisma's P2002. The rule reports a `create`, `createMany` or `createManyAndReturn` that follows a `findUnique` or `findFirst` on the same model in the same function (looking through a `$transaction` callback to the method that opens it), when its data writes a field the find looked up (or either side is not a literal, or the data holds a nested relation write such as `connect`) and the two are not in exclusive branches, unless it sits in a `try` whose `catch` checks `'P2002'` or a name in `uniqueViolationHelpers`, or before a `.catch(...)` that does. It leaves alone `OrThrow` finds, a parent read by id before a child create, an `upsert`, `createMany` with `skipDuplicates: true`, find and create on different models or in different functions, and models listed in `ignoreModels`.

The rule is opt-in: it is not in `recommended`, so a project that spreads `recommended` as-is sees no new errors.
