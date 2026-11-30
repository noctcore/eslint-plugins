---
'@noctcore/eslint-plugin-three': patch
---

`instanced-mesh-needs-update` resolves `BatchedMesh` receivers more exactly, and the lazy-initialisation guards the frame-loop and render rules share read two more shapes.

No longer reported in `instanced-mesh-needs-update` (a `BatchedMesh` uploads by itself, so the fix in the message would throw):

- a private field: `#mesh = new BatchedMesh()` with `this.#mesh.setMatrixAt()`;
- a public field of a parent class declared in the same file (`class A extends B`, where `B` has `mesh = new BatchedMesh()` or writes `this.mesh = new BatchedMesh()`), at any depth;
- a hook or factory named after the class, read as an identifier: `const ref = useBatchedMeshRef()`;
- a variable, class field, constructor parameter property or parameter typed as one: `const mesh: BatchedMesh = scene.getObjectByName('props')`, `constructor(private mesh: BatchedMesh)`.
- a value cast to one where it is stored: `ref.current = scene.children[0] as BatchedMesh`.

Newly reported in `instanced-mesh-needs-update`, because the receiver is not known to be a `BatchedMesh`:

- a declaration that names both classes: `flag ? new BatchedMesh() : new InstancedMesh()`, `useRef<BatchedMesh | InstancedMesh>()`;
- the `InstancedMesh` property of an object literal that holds both (`meshes.swarm` in `{ props: new BatchedMesh(), swarm: new InstancedMesh() }`; `meshes.props` stays unreported), and any property of a literal with a spread;
- a variable or field declared as a `BatchedMesh` and later written with an `InstancedMesh` or with a value the file says nothing about (`mesh = pool.pop()`);
- a declaration that only mentions the class in a string (`getObjectByName('BatchedMesh')`);
- a write whose mesh only looked handled: a variable of the same name built, returned or passed on in an inner block, or a nested class writing its own `this.mesh = new InstancedMesh()`. The "built here, returned or handed to a call" checks now follow the receiver's own variable or class.

No longer reported in `no-allocation-in-frame-loop` and `no-resource-creation-in-render` (each is a once-only initialisation):

- an assignment guarded by `typeof target === 'undefined'`, or after an early return on `typeof target !== 'undefined'`;
- an assignment after an early return that sits in a bare block (`{ if (ref.current) return; } ref.current = new Vector3()`);
- a private field guarded by its own name (`if (!this.#v) this.#v = new Vector3()`).

No longer reported in `no-react-state-in-frame-loop`: a setter called after an early return that sits in a bare block (`{ if (done) return; } setDone(true)`), which is conditional like any other early return.
