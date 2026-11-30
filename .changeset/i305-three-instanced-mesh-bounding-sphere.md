---
'@noctcore/eslint-plugin-three': minor
---

New opt-in rule `instanced-mesh-bounding-sphere`. three.js culls an `InstancedMesh` against one bounding sphere that it computes the first time the mesh is drawn and never again, so instances that later leave that volume make the whole mesh disappear while it is still on screen. The rule reports `setMatrixAt()` inside a frame loop (`useFrame`, `setAnimationLoop`, a self-scheduling `requestAnimationFrame` function) in a file that creates an instanced mesh itself (`new InstancedMesh()` or `<instancedMesh>`) and mentions none of `computeBoundingSphere`, `boundingSphere` and `frustumCulled`. The fix is `computeBoundingSphere()` after the writes, or `frustumCulled = false`.

This is advice, not proof: whether instances leave their first volume is a runtime fact, so instances that only spin or wrap around inside a fixed volume are reported too. To keep the other direction quiet, a mesh that reaches the file as a parameter, a prop or an import is not reported, nor are writes outside a frame loop, a `BatchedMesh`, or any file that mentions one of the three names above, for whichever mesh. Not in `recommended`.
