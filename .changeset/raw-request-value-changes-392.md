---
'@noctcore/eslint-plugin-security': patch
---

Five injection rules report a raw request value that may be changed in place between its check and its use.

Behaviour change: `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `no-unescaped-html-response` and `require-path-containment` newly report a raw request field (a query, body or cookie value, a field of `await req.json()`, or, in the first four rules, a NestJS `@Query('x')` or `@Body('x')` parameter with no pipe) that passed a regex or a loose comparison and is then changed in place, or handed to a call the rule cannot read, before it is used. Projects that spread `recommended` can see new errors in ordinary safe code too: a logger, tracking or database call that receives the value after the check (`logger.info(x)`, `logger.info({ x })`, `db.save(x)`), a second check imported from another module, the value given to a method of `this`, to a component or to an object whose own method is then called, a callback registered after the check that reads it, a check outside a loop that hands the value on, and a value normalised with `if (typeof x !== 'string') x = '/'` or checked with `Array.isArray(x)` or `assert(typeof x === 'string')`. A helper of the file called before the check is reported when it hands the value on later (in a timer, or as an async helper that is not awaited). `console.log(x)` is reported only in a file that may replace `console` methods, for example one that hands `console` itself to a function. No existing report goes away.

Action needed: put `typeof x === 'string'` in the check, or read the field with `String(req.query.x)`.

Docs: /rules/security/no-user-controlled-redirect/

A query or body field can be an array. A regex reads an array as its text, so `x.push('//evil.com')` after the check, also inside a helper, changed what the redirect, the request, the command, the page or the path received, and the rules kept the check as proof. An unknown call before the check, a helper of the file that only reads the value, route parameters and headers, and a strict allowlist (`includes`, `has`, `===`) stay quiet.
