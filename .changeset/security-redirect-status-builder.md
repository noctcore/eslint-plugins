---
"@noctcore/eslint-plugin-security": patch
---

`no-user-controlled-redirect` reads a target-first redirect when the status is a binding that holds only numbers, or one of the string statuses `300`, `301`, `302`, `303`, `307` and `308`. When the last argument is not a status, every argument that is not a status is read, so `res.redirect(req.query.next, 'next')` reports the target. `ctx.response.redirect().toPath(url)`, a binding that holds the builder, and `response.redirect(path).toPath(url)` are sinks. A `toPath` whose receiver is not that builder is left alone. A binding with a nested or compound write is not followed.
