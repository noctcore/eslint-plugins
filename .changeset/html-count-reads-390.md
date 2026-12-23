---
'@noctcore/eslint-plugin-security': patch
---

`no-unescaped-html-response` reports more `.length` and `.size` reads of request data, and accepts `const { length } = rows` over the result of a call.

Behaviour change: `x.length` and `x.size` written into HTML are newly reported when `x` is a name a `const` takes from the request (`const { body } = req`, then `body.size`), `||`, `??`, `&&` or `?:` with request data as a possible value (`(req.query || rows).length`), `JSON.parse` of request data (`JSON.parse(req.body.raw).length`), or `ctx.request.body` or a member of it. A sender can put a string under either name. This also reports code that is safe because the value is a real list, string or file: `const { file } = req` then `file.size`, `const { files } = req` then `files.length`, `(req.query.tags || []).length`, `const { headers } = req` then `headers.accept.length`, and a value the code checked first (`Array.isArray(items) ? items.length : 0` after `const { body: { items } } = req`, or `(Array.isArray(req.query.tags) ? req.query.tags : []).length`). Write `Number(items.length)` there. The rule is opt-in, so `recommended` is unchanged.

`const { length } = rows`, with `length` as the only key, is no longer reported when `rows` is the result of a function outside the file that is given no request object, and the file uses the object that function belongs to only for that call, such as `await db.all()` or `await searchProducts(String(req.query.q))`. A second writing of `db` or `all` in the file, also as a member (`container.db`) or within a string other than the path of an import or `require`, or a computed key anywhere in the file (`MAP[char]`) keeps the report. So does a module imported whole under a name its path does not give it (`import db from './database'`). So does a list method whose callback is not an arrow function of at most two parameters. A count from an injected service (`const { length } = await this.search.find(q)`) keeps it too: read `rows.length` or write `Number(length)`. The rule doc lists what is accepted. A destructured `size`, and `length` beside other keys, are judged as before.

Docs: /rules/security/no-unescaped-html-response/
