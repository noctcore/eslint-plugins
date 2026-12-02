---
"@noctcore/eslint-utils": patch
"@noctcore/eslint-plugin-electron": patch
"@noctcore/eslint-plugin-security": patch
---

A containment base is judged through every write that can still run when the test does. An earlier write, a write in a branch or a closure, or another name that holds that binding no longer lets the test pass, including when `path.relative` is stored and the base was set to `/` or to another directory. What the write stores does not matter. A destructured alias is that same name (`const [b] = [a]`, `const { b } = { b: a }`). A destructuring whose initializer is missing, or whose pattern cannot be read, is not a settled base. A `let` or `var` in a function or module that calls `eval` directly, or that has a `with`, is not settled either, even with no assignment in the file. A `const` is not affected by that. A parameter is treated as a fixed base; a caller that passes a setting-derived directory is not followed. A member write (`o.c = '/'`) and a destructured literal (`const [b] = ['/']`) are not followed. A `for...of` or `for...in` variable is the collection it walks, and a `for...of` of an array literal in the loop head is a base only when every element is (a broad literal inside a named array is not looked for).

In the electron rule, a base built from the setting is not a fixed directory for an ordinary containment check. That includes `path.dirname(setting)`, `setting.slice(...)`, a `const` that holds either, a destructured copy (`const [b] = [path.dirname(setting)]`, `const { b } = { b: path.dirname(setting) }`), `await path.dirname(setting)`, a tagged template (`` String.raw`${setting}` ``), `new URL(setting).pathname`, and a local helper that returns one (`const baseOf = () => path.dirname(setting)`). A shape the walk does not handle still counts when a name inside it is reached by the setting or cannot be resolved.

Reports removed: none.
