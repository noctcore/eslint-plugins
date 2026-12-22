---
'@noctcore/eslint-plugin-security': patch
---

Judge `x.length` and `const { length } = x` by one test in `no-unescaped-html-response`: whether the requester may have built `x`.

Behaviour change: `no-unescaped-html-response`, in `recommended`, newly reports a `.length` or `.size` in HTML when its object comes from the request by a route the rule did not follow: `const { body } = req; body.size`, `(req.query || rows).length`, `JSON.parse(req.body.raw).length`, `ctx.request.body.size`, `const { items } = await req.json(); items.length`, a copy or a merge of request data, a parameter that a call in the same file fills with it, and a name read inside `with (req.body)`. Some ordinary safe code reports too: an object literal whose own `size` or `length` the rule cannot see is a number (`{ size: total }`), a parsed list checked with `Array.isArray` when it is held in a `let` or a parameter, a first parameter destructured under a request field name in a function the file never calls (`({ headers, rows }) => ...` reading `headers.length`), a list from a validating reader (`c.req.valid('json').items.length`), and a value that needs more than 2000 steps to follow. In the other direction, `const { length } = x` alone no longer reports for a source the request did not build, such as `await db.all()`, a parameter or an import. That also goes quiet for a record with a text `length` column, and for request data the rule does not follow (through `this`, `res.locals`, a session, `Reflect.get`, `Object.defineProperty` or an unknown function that returns its argument). A destructured `size`, and `length` beside other keys, are judged as before.

Action needed: where a new report is on a value you know to be a number, write `Number(x.length)`.

Docs: /rules/security/no-unescaped-html-response/
