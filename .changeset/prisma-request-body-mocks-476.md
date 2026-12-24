---
'@noctcore/eslint-plugin-prisma': patch
---

`no-request-body-in-write` no longer checks a file that imports from `msw`, `msw/*` or `@mswjs/data`.

Writes in such mock request handlers go to an in-memory store, not to Prisma.

Behaviour change: a file that imports one of these modules and also writes through a real Prisma client is no longer checked.

Docs: /rules/prisma/no-request-body-in-write/
