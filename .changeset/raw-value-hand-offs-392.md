---
'@noctcore/eslint-plugin-security': patch
---

A check on a raw request value stops counting once the value is handed to other code before the sink.

Behaviour change: `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `require-path-containment` and `no-unescaped-html-response` report a value they trusted before when three things hold. The value is a `const` taken as it is from the query, the body or the cookies of a request (`const next = req.query.next`, `const { next } = await request.json()`), which may be an array. A regex, `includes(String(next))` or host check approved it. Then a call received it before the sink: straight (`mutate(next)`), spread, in a literal argument, or through a `const` object or array that holds it (`box.v.push('//evil')`). When the sink is in a callback, a call written below the callback counts too.

Ordinary safe code newly reports: a logger (`logger.info(next)`), a query (`db.find({ next })`), a session or cookie call (`res.cookie('next', next)`), a second check from another module after the first (`!RE.test(next) || !isSafe(next)`), and any other call the rule cannot read, `Array.from(next)` included. A type assertion (`as string`) or an `Array.isArray(next)` test does not keep the check.

Action needed: test the type in the check (`typeof next !== 'string' || !RE.test(next)`) or convert the value first (`String(req.query.next)`). Either one makes it a string, which no call can change.

The answer stays the same for `console` methods, global conversions, `node:path` functions, literal regexes, functions declared in the same file, a value nested deeper in an argument, route params and headers.

Docs: /rules/security/no-user-controlled-redirect/
