---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` reads two more shapes of a redirect on a response object, both silent before:

- **The target named first.** A callee read by its last argument (`res.redirect`, `response.redirect`, or a configured callee with `urlArgument: 'last'`) reads its first argument instead when the last one is a number or boolean literal and the first is not a number literal: `res.redirect(req.query.next, 302)` and `response.redirect(request.input('next'), true, 301)`. Before, the trailing literal was read as the target and the call passed.
- **The redirect builder.** `response.redirect().toPath(url)`, also after `.status(...)`, `.withQs(...)` and `.clearQs()`. The builder is the call with no argument of a redirect callee whose receiver is in `responseObjects`; a `toPath` on anything else is not read, and `back()` and `toRoute(...)` take no URL.

No report is removed.
