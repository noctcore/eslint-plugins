---
'@noctcore/eslint-plugin-security': patch
---

Follow redirect builder bindings written in branches or loops in `no-user-controlled-redirect`.

`no-user-controlled-redirect` now follows every plain `=` write to a redirect builder binding that can reach a `.toPath(...)` call (including writes in branches and loops), rather than only the last `=` in source order. Projects using `recommended` may see new errors when a redirect builder is assigned in a branch or loop.
