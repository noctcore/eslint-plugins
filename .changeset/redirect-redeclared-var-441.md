---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` now follows a redirect builder binding declared more than once with `var` in the same function.

This also covers a `var` that redeclares a parameter or a function declaration (`function h(r) { var r = response.redirect(); r.toPath(url) }`): the parameter or function holds a value that is not the builder from the start of the function, and a parameter default counts as a value it can hold.
