---
'@noctcore/eslint-plugin-three': patch
---

`instanced-mesh-needs-update` resolves `BatchedMesh` receivers more exactly, and the lazy-initialisation guards the frame-loop and render rules share read two more shapes.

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
