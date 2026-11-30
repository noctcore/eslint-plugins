---
'@noctcore/eslint-plugin-three': minor
---

`no-allocation-in-frame-loop` now reports `.clone()` of an object's transform fields inside a frame loop, which allocates a new math object on every frame the same way `new Vector3()` does: `mesh.position.clone().add(offset)`, `camera.quaternion.clone()`, `ref.current.matrixWorld.clone()`. The rule is in `recommended`, so these are new errors for a config that spreads the preset.

Without type information any other `.clone()` could be anything, so only this subset is read:

- the receiver is an identifier or member chain that ends in `position`, `quaternion`, `rotation`, `scale`, `up`, `matrix`, `matrixWorld`, `matrixWorldInverse`, `projectionMatrix` or `projectionMatrixInverse`. `velocity.clone()`, `controls.target.clone()`, a bare `position.clone()` and a field of a call result or an indexed element are not reported;
- the call takes no arguments and runs on every frame. A clone under an `if`, a `? :`, the right side of `&&` / `||` / `??` or a `switch` case is not reported (a snapshot taken when something happens is not a per-frame cost), and neither is one stored once (`home.current ??= mesh.position.clone()`).
