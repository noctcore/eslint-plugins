---
'@noctcore/eslint-plugin-three': minor
---

New opt-in rule `explicit-shadow-map-type`, gated on the three.js version the project uses. three.js r182 made `PCFShadowMap` filter softly and deprecated `PCFSoftShadowMap` for `WebGLRenderer`; from r183 the renderer logs a warning and swaps the type, and r186 removed it from `WebGPURenderer` as well. On r182 or later the rule reports:

- every use of `PCFSoftShadowMap` imported from three.js (`renderer.shadowMap.type = PCFSoftShadowMap`, `THREE.PCFSoftShadowMap`, `<Canvas shadows={{ type: PCFSoftShadowMap }}>`);
- `<Canvas shadows>`, `shadows={true}` and `shadows="soft"` on React Three Fiber below 10, where each of them selects `PCFSoftShadowMap`. React Three Fiber 10 maps them to `PCFShadowMap`, so they are not reported there.

The versions come from the new `threeVersion` (a revision, `186`) and `fiberVersion` (a major, `9`) options or, when those are unset, from disk: the lowest version of the `three` / `@react-three/fiber` range in the nearest `package.json` that declares it, then the installed copy under `node_modules` when the range is not a version range (`catalog:`, `workspace:`, a tag). A declared range that still allows a release below r182 (`>=0.170.0`) is not reported, whatever is installed. When the three.js version cannot be read the rule reports nothing, and when the React Three Fiber version cannot be read the `<Canvas shadows>` shapes are not reported.

Not in `recommended`: the deprecated type still renders (as `PCFShadowMap`), so when to rename it is the project's call.
