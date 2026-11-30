---
'@noctcore/eslint-plugin-three': minor
---

New opt-in rule `no-deprecated-clock`, gated on the three.js version the project uses. three.js r183 deprecated `Clock`, and its constructor logs a warning every time one is built. On r183 or later the rule reports `new Clock()` and `new THREE.Clock()` where the class is imported from three.js, and points at `Timer` and its different contract (`timer.update()` once per frame, then `getDelta()` / `getElapsed()`).

The version comes from the `threeVersion` option (a revision, `183`) or, when it is unset, from disk: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed `node_modules/three` when the range is not a version range (looked up from the linted file's directory to the workspace root, or, without one, no further than the first directory with a `package.json`, and not at all when there is none). When the version cannot be read the rule reports nothing. A clock the code does not construct is never reported, so React Three Fiber's `state.clock` and `useThree((state) => state.clock)` stay silent.

Not in `recommended`: the deprecated class still works, so when to move to `Timer` is the project's call.
