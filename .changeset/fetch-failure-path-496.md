---
'@noctcore/eslint-plugin-contracts': patch
---

`fetch-must-check-ok` accepts a body read on the failure path or with its own fallback, and `expect(res.status).toBe(200)` as a status check.

Behaviour change: a `.json()` call where the check has shown the response is bad is no longer reported when that path ends in `throw` or a bare `return` and returns no value. A status test shows that only when no success is on its other side: `===` or `!==` with 200, or a split at 300 or above. A parsed error body that is returned, yielded or carried out by a `break` or `continue` is reported as before. So is an error body read of a response that is assigned more than once, or checked through an alias such as `const ok = res.ok`. There is no option to report the allowed reads again.

A `.json()` call that has its own `.catch`, or a `try` of its own, is no longer reported either when the function tells failed responses from good ones with `ok` or a status split, before or after the parse.

Docs: /rules/contracts/fetch-must-check-ok/
