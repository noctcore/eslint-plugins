---
'@noctcore/eslint-plugin-contracts': patch
---

`fetch-must-check-ok` accepts a body read on the failure path or with its own fallback, and `expect(res.status).toBe(200)` as a status check.

Behaviour change: a `.json()` call where the check has shown the response is bad is no longer reported when that path ends in `throw` or a bare `return` and returns no value. A status test shows that only when no success is on its other side: `===` or `!==` with 200, or a split at 300 or above. A parsed error body that is returned, yielded or carried out by a `break` or `continue` is not accepted by this. Neither is an error body read of a response that is assigned more than once, or checked through an alias such as `const ok = res.ok`. There is no option to report the allowed reads again.

A `.json()` call with a fallback of its own is no longer reported either when the status is asked for on its way in the same function: it stands in a branch of an `if` that tells failed responses from good ones, or of an `if` for named status codes, or such a failure `if` stands before it or is the very next statement. A ternary, and a check the code may not reach, do not count. A fallback is an inline `.catch` handler that gives back a value, or a `try` around that statement alone whose `catch` and `finally` do not leave. The check does not have to guard the body, so a check that only logs, and an error body stored and returned later, are no longer reported.

Docs: /rules/contracts/fetch-must-check-ok/
