---
'@noctcore/eslint-plugin-security': patch
---

A check on a raw request value stops counting once the value is handed to other code before the sink.

Behaviour change: `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `require-path-containment` and `no-unescaped-html-response` report a value they trusted before when three things hold. The value is a `const` taken as it is from the query, the body or the cookies of a request (`const next = req.query.next`, `const { next } = await request.json()`), which may be an array. A regex, `includes(String(next))` or host check approved it. Then a call received it before the sink: straight (`mutate(next)`), spread, in a literal argument, or through a `const` object or array that holds it (`box.v.push('//evil')`). When the sink is in a callback, a call written below the callback counts too.

Ordinary safe code newly reports: a logger (`logger.info(next)`), a query (`db.find({ next })`), a session or cookie call (`res.cookie('next', next)`), a second check from another module after the first (`!RE.test(next) || !isSafe(next)`), and any other call the rule cannot read, `Array.from(next)`, `Object.prototype.hasOwnProperty.call(ROUTES, next)` (`Object.hasOwn` does not) and a method or class of the same file included. So does a `node:path` function reached another way: taken from `path` by another `const` (`const { join } = path`), an inline `require('path').join(...)`, `await import('node:path')`, or TypeScript's `import path = require('path')`. An earlier sink call with the same value counts too, such as a first `res.redirect(next)`, `execFile('ls', [next])` or `got(next)`. So does a call in a branch that leaves, unless the last statement of that branch is itself a `return`, `throw`, `break` or `continue`: a branch that ends in a `try` or an `if`/`else` whose arms all return still counts. A type assertion (`as string`) or an `Array.isArray(next)` test does not keep the check.

Action needed: test the type in the check (`typeof next !== 'string' || !RE.test(next)`) or convert the value first (`String(req.query.next)`). Either one makes it a string, which no call can change. Write the test on the name itself, in the condition: a `const isText = typeof next === 'string'` tested later does not count, and neither does a loose `next == '/home'`, which an array can pass.

The answer stays the same for `console` methods, conversions such as `String(next)`, `Number(next)` or `encodeURIComponent(next)` and `fetch`, each written with the bare global name (`globalThis.fetch(next)`, `btoa(next)` and `escape(next)` count as other calls), functions called on the import or `require` binding of `node:path` itself (`path.join`, `path.posix.join`, `join` from `import { join }` or `const { join } = require('path')`), literal regexes, a function declaration or `const` function of the same file called by its name, a value nested deeper in an argument, route params and headers.

A callee named like a member every object has (`toString.call(next)`, `hasOwnProperty.call(TABLE, next)`) no longer makes these rules throw.

Docs: /rules/security/no-user-controlled-redirect/
