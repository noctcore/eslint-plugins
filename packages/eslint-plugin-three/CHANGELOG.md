# @noctcore/eslint-plugin-three

## 0.1.2

Release notes for the publish run with this version, with every package it published and the full text of each entry: [2026-12-19](https://github.com/noctcore/eslint-plugins/releases/tag/2026-12-19).

### Patch Changes

- Updated dependencies: `@noctcore/eslint-utils@0.4.0`

## 0.1.1

### Patch Changes

- [#375](https://github.com/noctcore/eslint-plugins/pull/375) [`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01) Thanks [@dependabot](https://github.com/apps/dependabot)! - Require @typescript-eslint/utils 8.74 or newer. Rule behavior is unchanged; the plugins now follow the narrower object literal member types that release ships.
- Updated dependencies [[`296da79`](https://github.com/noctcore/eslint-plugins/commit/296da799c39d7f40963ffb6c8d6792466fc6ac01), [`f2b2aa9`](https://github.com/noctcore/eslint-plugins/commit/f2b2aa94843f4fe91ffad314521aa896f0f8046f)]:
  - @noctcore/eslint-utils@0.3.1

## 0.1.0

### Minor Changes

- [#377](https://github.com/noctcore/eslint-plugins/pull/377) [`8990ad4`](https://github.com/noctcore/eslint-plugins/commit/8990ad40cb3ca911d3a67946a03cafb10082ed95) Thanks [@Shironex](https://github.com/Shironex)! - New opt-in rule `explicit-shadow-map-type`, gated on the three.js version the project uses. three.js r182 made `PCFShadowMap` filter softly and deprecated `PCFSoftShadowMap` for `WebGLRenderer`; from r183 that renderer logs a warning and swaps the type, and r186 removed the soft filter from `WebGPURenderer` as well. The rule reports from r182, or from r186 in a file that imports `three/webgpu`, `three/tsl` or one of `extraModules` (a re-export may be either build):
  
  - every use of `PCFSoftShadowMap` imported from three.js (`renderer.shadowMap.type = PCFSoftShadowMap`, `THREE.PCFSoftShadowMap`, `<Canvas shadows={{ type: PCFSoftShadowMap }}>`);
  - `<Canvas shadows>`, `shadows={true}` and `shadows="soft"` when the project is known to run React Three Fiber below 10, where each of them selects `PCFSoftShadowMap`. React Three Fiber 10 maps them to `PCFShadowMap`, so they are not reported there.
  
  The versions come from the new `threeVersion` (a revision, `186`) and `fiberVersion` (a major, `9`) options or, when those are unset, from disk, looked up from the linted file's directory to the workspace root (without one, no further than the first directory with a `package.json`, and not at all when there is none). For three.js: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed copy under `node_modules` when the range is not a version range (`catalog:`, `workspace:`, a tag). A declared range that still allows a release below r182 (`>=0.170.0`) is not reported, whatever is installed. For React Three Fiber the whole declared range has to be below 10 (`^9.8.2`, `>=8 <10`); a range that is open upwards (`>=9`, `*`) or is not a version range falls to the installed copy. When the three.js version cannot be read the rule reports nothing, and when the project is not known to be below React Three Fiber 10 the `<Canvas shadows>` shapes are not reported.
  
  Not in `recommended`: the deprecated type still renders (as `PCFShadowMap`), so when to rename it is the project's call.

- [#377](https://github.com/noctcore/eslint-plugins/pull/377) [`5e5def7`](https://github.com/noctcore/eslint-plugins/commit/5e5def7b7e128d32d04d7a1e9b84a56317b47654) Thanks [@Shironex](https://github.com/Shironex)! - New opt-in rule `no-deprecated-clock`, gated on the three.js version the project uses. three.js r183 deprecated `Clock`, and its constructor logs a warning every time one is built. On r183 or later the rule reports `new Clock()` and `new THREE.Clock()` where the class is imported from three.js, and points at `Timer` and its different contract (`timer.update()` once per frame, then `getDelta()` / `getElapsed()`).
  
  The version comes from the `threeVersion` option (a revision, `183`) or, when it is unset, from disk: the lowest version of the `three` range in the nearest `package.json` that declares it, then the installed `node_modules/three` when the range is not a version range (looked up from the linted file's directory to the workspace root, or, without one, no further than the first directory with a `package.json`, and not at all when there is none). When the version cannot be read the rule reports nothing. A clock the code does not construct is never reported, so React Three Fiber's `state.clock` and `useThree((state) => state.clock)` stay silent.
  
  Not in `recommended`: the deprecated class still works, so when to move to `Timer` is the project's call.

- [#377](https://github.com/noctcore/eslint-plugins/pull/377) [`94ff03c`](https://github.com/noctcore/eslint-plugins/commit/94ff03c727e6d0e8c83b08ab272ed789d87b18d3) Thanks [@Shironex](https://github.com/Shironex)! - `no-allocation-in-frame-loop` now reports `.clone()` of a three.js object's transform fields inside a frame loop, which allocates a new math object on every frame the same way `new Vector3()` does: `mesh.current.position.clone().add(offset)`, `camera.quaternion.clone()`, `dummy.matrixWorld.clone()`. The rule is in `recommended`, so these are new errors for a config that spreads the preset.
  
  Without type information any other `.clone()` could be anything, so only this subset is read:
  
  - the field is `position`, `quaternion`, `rotation`, `scale`, `up`, `matrix`, `matrixWorld`, `matrixWorldInverse`, `projectionMatrix` or `projectionMatrixInverse`;
  - the object is known to be a three.js one from the file's own declarations: built with `new` from a class imported from three.js (also in `useMemo`), typed as a three.js type, `ref.current` of a ref typed or initialised that way (`useRef<THREE.Mesh>()`), or the `camera` / `scene` React Three Fiber hands out through `useFrame` state and `useThree`. `keys.up.clone()`, an untyped prop or store value, `useRef(null)`, a `this.mesh` field and a field of a call result are not reported;
  - the call takes no arguments and runs on every frame the object exists. A clone under an `if`, a `? :`, the right side of `&&` / `||` / `??` or a `switch` case, or after an early return on such a condition, is not reported (a snapshot taken when something happens is not a per-frame cost). A check that only asks whether the cloned object is there (`if (!mesh.current) return;`, `if (mesh.current) { ... }`) is not a condition. A clone stored once (`home.current ??= mesh.current.position.clone()`) is not reported either.

- [#301](https://github.com/noctcore/eslint-plugins/pull/301) [`a0f06ae`](https://github.com/noctcore/eslint-plugins/commit/a0f06aef06c23a84d0e8d1092376853cee8af1e9) Thanks [@Shironex](https://github.com/Shironex)! - New package `@noctcore/eslint-plugin-three` for three.js and React Three Fiber code, starting at 0.1.0 with nine rules. They need no type information, and every rule except `capability-probe-performance-caveat` runs only in files that import `three`, a `three/*` subpath, `three-stdlib` or an `@react-three/*` package (add a project module that re-exports three.js through the `extraModules` option). A new install that spreads `recommended` turns on seven rules at `error`, so a scene with these defects fails lint from the first run:
  
  - `renderer-dpr-cap`: `setPixelRatio(window.devicePixelRatio)`, `Math.max(devicePixelRatio, n)`, and a literal ratio or `Math.min` cap above `maxDpr` (default 2), in `setPixelRatio()` and R3F `<Canvas dpr>`. A Canvas without `dpr` is fine, because R3F defaults to `[1, 2]`.
  - `require-dispose`: a geometry, material, texture or render target created in `useEffect` / `useLayoutEffect`, put in the scene or followed by a cleanup, and never disposed. Resources that leave the effect, or that the cleanup hands to a disposal helper, are left alone.
  - `no-resource-creation-in-render`: the same resources, and loaders, constructed directly in a component body. React's lazy ref idiom (`if (ref.current === null) ref.current = new X()`, `ref.current ??= new X()`) is allowed.
  - `no-allocation-in-frame-loop`: `new Vector3()` and the other math classes, or a GPU resource, inside `useFrame`, `setAnimationLoop` or a self-scheduling `requestAnimationFrame` function. Lazy initialisation, including behind an early return, is allowed.
  - `no-react-state-in-frame-loop`: a `useState` setter or `useReducer` dispatch called unconditionally in a frame loop (not under a condition or after an early return).
  - `update-projection-matrix-after-camera-change`: `fov`, `aspect`, `near`, `far`, `zoom` or an orthographic bound assigned on a camera with no `updateProjectionMatrix()` after it in the same function.
  - `instanced-mesh-needs-update`: `setMatrixAt()` / `setColorAt()` with no `instanceMatrix.needsUpdate` / `instanceColor.needsUpdate` in the same function.
  
  Two opt-in rules, left out of `recommended`:
  
  - `capability-probe-performance-caveat`: a WebGL `getContext()` support check without `failIfMajorPerformanceCaveat: true`, which passes on software renderers.
  - `shadow-map-size-cap`: a literal `shadow.mapSize` above `maxMapSize` (default 2048), in code or R3F `shadow-mapSize` props.

### Patch Changes

- [#377](https://github.com/noctcore/eslint-plugins/pull/377) [`c837b43`](https://github.com/noctcore/eslint-plugins/commit/c837b43c2e7cec16ec0f214178a3495828534ee4) Thanks [@Shironex](https://github.com/Shironex)! - `instanced-mesh-needs-update` resolves `BatchedMesh` receivers more exactly, and the lazy-initialisation guards the frame-loop and render rules share read two more shapes.
  
  No longer reported in `instanced-mesh-needs-update` (a `BatchedMesh` uploads by itself, so the fix in the message would throw):
  
  - a private field: `#mesh = new BatchedMesh()` with `this.#mesh.setMatrixAt()`;
  - a public field of a parent class declared in the same file (`class A extends B`, where `B` has `mesh = new BatchedMesh()` or writes `this.mesh = new BatchedMesh()`), at any depth, when the child class itself says nothing about the field;
  - a hook or factory named for the class, as the outermost call of the stored value, by exact name: `useBatchedMesh()` (the value), `useBatchedMeshRef()` (its `.current`), `createBatchedMesh()`, `makeBatchedMesh()` or `buildBatchedMesh()`;
  - a declaration typed as `BatchedMesh` itself (optionally `| null | undefined`): a variable, a parameter of a function around the loop, a class field, a constructor parameter property, and `RefObject<BatchedMesh>` / `MutableRefObject<BatchedMesh>` for `.current`. The type also speaks for values the rule cannot read (`const mesh: BatchedMesh = scene.getObjectByName('props')`);
  - a value cast to `BatchedMesh` where it is stored: `ref.current = scene.children[0] as BatchedMesh`.
  
  In each case every other declaration and write of the same variable or field must agree, and an `InstancedMesh` among them always wins, also over a type or a cast.
  
  Newly reported in `instanced-mesh-needs-update`, because the receiver is not known to be a `BatchedMesh`:
  
  - a declaration with two outcomes that do not agree: `flag ? new BatchedMesh() : new InstancedMesh()`, `useRef<BatchedMesh | InstancedMesh>()`;
  - the `InstancedMesh` property of an object literal that holds both (`meshes.swarm` in `{ props: new BatchedMesh(), swarm: new InstancedMesh() }`; `meshes.props` stays unreported), and any property of a literal with a spread;
  - a variable or field declared as a `BatchedMesh` and later written with an `InstancedMesh`, with a value the file says nothing about (`mesh = pool.pop()`), or by a write the rule cannot read (`[mesh] = pool`, `for (mesh of swarms)`, `mesh &&= next`);
  - a holder that is replaced or filled after the fact: `meshes = load()` for `meshes.props`, a computed key (`meshes[key] = ...`), `Object.assign(meshes, loaded)`, a direct alias such as `const holder = meshes`; and a holder that may already hold something else: `cached ?? { mesh: new BatchedMesh() }`, `state.mesh ??= new BatchedMesh()` on a holder the file cannot read;
  - state whose setter is used: `const [mesh, setMesh] = useState(() => new BatchedMesh())` with any use of `setMesh`;
  - a declaration that only mentions the class: in a string (`getObjectByName('BatchedMesh')`), in a callback (`find((c) => !(c instanceof BatchedMesh))`), in a call inside the arguments, or in a type that is not the class itself (`Exclude<AnyMesh, BatchedMesh>`);
  - a write whose mesh only looked handled: a variable of the same name built, returned or passed on in an inner block, or a nested class writing its own `this.mesh = new InstancedMesh()`. The "built here, returned or handed to a call" checks now follow the receiver's own variable or class.
  
  No longer reported in `no-allocation-in-frame-loop` and `no-resource-creation-in-render` (each is a once-only initialisation):
  
  - an assignment guarded by `typeof target === 'undefined'`, or after an early return on `typeof target !== 'undefined'`;
  - an assignment after an early return that sits in a bare block (`{ if (ref.current) return; } ref.current = new Vector3()`);
  - a private field guarded by its own name (`if (!this.#v) this.#v = new Vector3()`).
  
  No longer reported in `no-react-state-in-frame-loop`: a setter called after an early return that sits in a bare block (`{ if (done) return; } setDone(true)`), which is conditional like any other early return.
  
  Newly reported in `no-allocation-in-frame-loop` and `no-resource-creation-in-render`: a guarded initialisation whose target the same pass empties again after filling it (`if (v.current) return; v.current = new Vector3(); use(v.current); v.current = undefined;`, also `delete cache.v`, and `cache = {}` for `cache.v`). The guard does not make it once-only, so it allocates on every frame or render. Only a plain statement after the assignment counts, in its block or a block around it and before any `return`: an emptying under a branch (`if (!dragging) { start.current = null; return; }`), before the assignment or in a nested function runs on another pass and is not counted.
  
  No longer reported in `no-allocation-in-frame-loop`, `no-resource-creation-in-render` and `require-dispose`: `new X()` where a local class, variable or parameter named `X` (or a local `THREE`) shadows the three.js import at that point. The name is now resolved through scope to the import.
- Updated dependencies [[`88d49c9`](https://github.com/noctcore/eslint-plugins/commit/88d49c9f5dc6366018dcc2cda9351426d873add3), [`57d72ff`](https://github.com/noctcore/eslint-plugins/commit/57d72ff1b4970e8c1d01587d10ca96ece0a0177f), [`a8cd70b`](https://github.com/noctcore/eslint-plugins/commit/a8cd70b23d98942e5a7a51fc856d4ffc26450da9), [`e3cab3e`](https://github.com/noctcore/eslint-plugins/commit/e3cab3e9964f045e3072eef4674a7972cd211d1c), [`eb46637`](https://github.com/noctcore/eslint-plugins/commit/eb46637f2de21dfc461dd73931dbb619258b79bf)]:
  - @noctcore/eslint-utils@0.3.0
