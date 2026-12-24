---
'@noctcore/eslint-plugin-prisma': minor
---

`no-raw-sql-outside-allowlist` leaves `recommended` and no longer reports a raw method that a test only uses as a mock.

On open-source projects too few of its reports were problems without a project's own allowlist. Quiet now: `.mock` and `.mockXxx` on a raw method, and `expect`, `vi.mocked` and `jest.mocked` around it, unless the result of `vi.mocked` or `jest.mocked` is called, tagged or run through `call`, `apply` or `bind`.

Behaviour change: `recommended` no longer checks raw SQL, including the `*Unsafe` methods, which did catch a real problem.

Action needed: to keep the check, add `'noctcore-prisma/no-raw-sql-outside-allowlist': 'error'` to your config.

Docs: /rules/prisma/no-raw-sql-outside-allowlist/
