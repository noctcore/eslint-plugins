---
'@noctcore/eslint-plugin-three': minor
---

`no-allocation-in-frame-loop` now reports `.clone()` of a three.js object's transform fields inside a frame loop, which allocates a new math object on every frame the same way `new Vector3()` does: `mesh.current.position.clone().add(offset)`, `camera.quaternion.clone()`, `dummy.matrixWorld.clone()`. The rule is in `recommended`, so these are new errors for a config that spreads the preset.

Without type information any other `.clone()` could be anything, so only this subset is read:

- the field is `position`, `quaternion`, `rotation`, `scale`, `up`, `matrix`, `matrixWorld`, `matrixWorldInverse`, `projectionMatrix` or `projectionMatrixInverse`;
- the object is known to be a three.js one from the file's own declarations: built with `new` from a class imported from three.js (also in `useMemo`), typed as a three.js type, `ref.current` of a ref typed or initialised that way (`useRef<THREE.Mesh>()`), or the `camera` / `scene` React Three Fiber hands out through `useFrame` state and `useThree`. `keys.up.clone()`, an untyped prop or store value, `useRef(null)`, a `this.mesh` field and a field of a call result are not reported;
- the call takes no arguments and runs on every frame the object exists. A clone under an `if`, a `? :`, the right side of `&&` / `||` / `??` or a `switch` case, or after an early return on such a condition, is not reported (a snapshot taken when something happens is not a per-frame cost). A check that only asks whether the cloned object is there (`if (!mesh.current) return;`, `if (mesh.current) { ... }`) is not a condition. A clone stored once (`home.current ??= mesh.current.position.clone()`) is not reported either.
