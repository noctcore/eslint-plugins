---
'@noctcore/eslint-plugin-security': patch
---

Follow redirect builder bindings written in branches or loops in `no-user-controlled-redirect`.

`no-user-controlled-redirect` now follows the paths of the function to find every write of a redirect builder binding that can still hold at a `.toPath(...)` call: through branches, loops, `switch` cases, labels, `break` and `continue`, and either side of a `? :`, `&&`, `||` or `??`, rather than taking only the last `=` in source order. An overwrite counts only when it runs on every path before the read. Projects using `recommended` may see new errors when a redirect builder is assigned in a branch, a loop or a ternary.
