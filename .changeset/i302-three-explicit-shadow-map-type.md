---
'@noctcore/eslint-plugin-three': minor
---

New opt-in rule `explicit-shadow-map-type`, gated on the three.js version the project uses. three.js r182 made `PCFShadowMap` filter softly and deprecated `PCFSoftShadowMap` for `WebGLRenderer`; from r183 that renderer logs a warning and swaps the type, and r186 removed the soft filter from `WebGPURenderer` as well. The rule reports from r182, or from r186 in a file that imports `three/webgpu`, `three/tsl` or one of `extraModules` (a re-export may be either build):

- every use of `PCFSoftShadowMap` imported from three.js (`renderer.shadowMap.type = PCFSoftShadowMap`, `THREE.PCFSoftShadowMap`, `<Canvas shadows={{ type: PCFSoftShadowMap }}>`);
- `<Canvas shadows>`, `shadows={true}` and `shadows="soft"` when the project is known to run React Three Fiber below 10, where each of them selects `PCFSoftShadowMap`. React Three Fiber 10 maps them to `PCFShadowMap`, so they are not reported there.

The versions come from the new `threeVersion` (a revision, `186`) and `fiberVersion` (a major, `9`) options or, when those are unset, from disk, looked up from the linted file's directory to the workspace root (without one, no further than the first directory with a `package.json`, and not at all when there is none). For three.js: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed copy under `node_modules` when the range is not a version range (`catalog:`, `workspace:`, a tag). A declared range that still allows a release below r182 (`>=0.170.0`) is not reported, whatever is installed. For React Three Fiber the whole declared range has to be below 10 (`^9.8.2`, `>=8 <10`); a range that is open upwards (`>=9`, `*`) or is not a version range falls to the installed copy. When the three.js version cannot be read the rule reports nothing, and when the project is not known to be below React Three Fiber 10 the `<Canvas shadows>` shapes are not reported.

Not in `recommended`: the deprecated type still renders (as `PCFShadowMap`), so when to rename it is the project's call.
