---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` now follows a redirect builder binding declared more than once with `var` in the same function, also when the `var` redeclares a parameter or a function declaration (`function h(r) { var r = response.redirect(); r.toPath(url) }`).
