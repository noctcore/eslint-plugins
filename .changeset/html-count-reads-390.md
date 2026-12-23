---
'@noctcore/eslint-plugin-security': patch
---

Judge `x.length` and `const { length } = x` in `no-unescaped-html-response` by whether the requester may have built `x`.

Behaviour change: `no-unescaped-html-response`, in `recommended`, newly reports a `.length` or `.size` in HTML when its object comes from the request by a route the rule did not follow: `const { body } = req; body.size`, `(req.query || rows).length`, `JSON.parse(req.body.raw).length`, `ctx.request.body.size`, `const { items } = await req.json(); items.length`, `@Body() { items }`, a body read with `readBody(req)` or from the request stream, the count of `Object.fromEntries` over search parameters, a form or headers, a copy or a merge of request data, a write through another name of the object, a function of the same file, and a name read inside `with (req.body)`.

Some ordinary safe code reports too:

- a member checked by an `if`: `if (!Array.isArray(body.items)) return;` and then `body.items.length`, with `body` from `await req.json()`, `const { body } = req` or `ctx.request.body`, and the same with `typeof body.name !== 'string'`. A check of a `const`, or inside the same `?:` or `&&`, is accepted.
- a value checked by another function (`assert(Array.isArray(items))`, `_.isArray(items)`, `isStringArray(items)`), by an `if` that leaves through `ctx.throw(400)`, or held in a `let` that is written again.
- elements checked with `every` in an `if`, and a value checked by `switch (typeof value)`. `filter` and `find` with such a check are accepted.
- a list from a validating reader (`c.req.valid('json').items.length`) or one a middleware left under a request field (`const { items } = req.valid.body`).
- an object literal whose own `size` or `length` the rule cannot see is a number (`{ size: total }`, `{ size: await db.count() }`), a `length` assigned such a value (`o.length = total`), and counts nested more than eight objects deep.
- a string or bytes the rule cannot tell from an object: `readBody(req)` or `json(req)` that returns text, `const { slug } = c.req.param(); slug.length`, `const { params } = ctx; params.id.length`, `const { cookies } = req; cookies.theme.length`, and the size of a cookie store (`const { cookies } = request; cookies.size`).
- a column called `request` on a parameter nobody in the file fills: `entry.request.headers.length` in an exported function that takes `entry`.
- a property of the request under a computed or symbol key (`req[ITEMS].length`).
- a first parameter destructured under a request field name in a function the file never calls (`({ headers, rows }) => ...` reading `headers.length`).
- a value that needs more than 4000 steps to follow, such as an object handed through dozens of functions that all call each other.

In the other direction, `const { length } = x` alone no longer reports for a source the request did not build, such as `await db.all()`, a parameter or an import, nor for `const { files } = req; const { length } = files`, a list the server builds. It still reports where a coarser reading of the file finds a way from the request to `x`, also one that is not followed for `x.length`: a function called through a parameter, a factory or an alias, a write through any other name of the object, a value kept on `this`, a `Map` or a global, one the same handler puts on `res.locals` or the session, a helper that fills `x` from the request in one of its calls. The rule also goes quiet for a record with a text `length` column, and for request data neither form follows: through `eval`, a parser under another name, a decorator of your own, an unknown function that returns or fills its argument, a callback another module stores and calls later (an event emitter), a request field only a framework fills (`req.fields`), what one handler leaves on `res.locals`, the session or `ctx.state` for another, or a request under another name. A destructured `size`, and `length` beside other keys, are judged as before.

Action needed: where a new report is on a value you know to be a number, write `Number(x.length)`, or bind the member first and check the binding.

Docs: /rules/security/no-unescaped-html-response/
