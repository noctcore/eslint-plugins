import { ruleTester } from '@noctcore/eslint-test-utils';

import { inThree } from '../inThree';

import { instancedMeshNeedsUpdateRule } from '../../src/rules/instanced-mesh-needs-update';

const IMPORT = "import { InstancedMesh, Object3D } from 'three';\n";

ruleTester.run('instanced-mesh-needs-update', instancedMeshNeedsUpdateRule, inThree({
  valid: [
    // The fix: the flag after the writes.
    `${IMPORT}function update(mesh: InstancedMesh) {}\nuseFrame(() => {
      for (let i = 0; i < count; i++) { ref.current.setMatrixAt(i, dummy.matrix); }
      ref.current.instanceMatrix.needsUpdate = true;
    });`,
    // A forEach loop and one flag around it.
    `${IMPORT}function place() {
      items.forEach((item, i) => { mesh.setMatrixAt(i, item.matrix); mesh.setColorAt(i, item.color); });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }`,
    // A helper that receives the mesh: its caller sets the flag.
    `${IMPORT}function write(mesh: InstancedMesh, i: number) { mesh.setMatrixAt(i, dummy.matrix); }`,
    // Built before it is ever rendered, then handed to the scene.
    `${IMPORT}function build() {
      const mesh = new InstancedMesh(geometry, material, 100);
      for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrix);
      scene.add(mesh);
    }`,
    // A local helper writes, the function around it sets the flag.
    `${IMPORT}useFrame(() => {
      const m = ref.current;
      const place = (slot: number) => { m.setMatrixAt(slot, matrix); m.setColorAt(slot, tint); };
      for (let i = 0; i < 10; i++) place(i);
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    });`,
    // One method writes, another sets the flag.
    `${IMPORT}class Batch {
      push(m: Matrix4) { this.mesh.setMatrixAt(this.n++, m); }
      end() { this.mesh.instanceMatrix.needsUpdate = true; }
    }`,
    // Built in a constructor.
    `${IMPORT}class Particles {
      constructor() {
        this.mesh = new InstancedMesh(geometry, material, 100);
        for (let i = 0; i < 100; i++) this.mesh.setMatrixAt(i, hidden);
      }
    }`,
    // Built and returned to the caller, never rendered yet.
    `${IMPORT}function build() {
      const mesh = new InstancedMesh(geometry, material, 100);
      for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrix);
      return mesh;
    }`,
    `${IMPORT}function build() { this.mesh.setMatrixAt(0, matrix); return this.mesh; }`,
    // BatchedMesh uploads by itself.
    `${IMPORT}function f() { batchedMesh.setMatrixAt(id, matrix); }`,
    // A BatchedMesh whose name does not say so, resolved through its declaration.
    `${IMPORT}import type { BatchedMesh } from 'three';
    function Props() {
      const ref = useRef<BatchedMesh>(null!);
      useFrame(() => { ref.current.setMatrixAt(0, m); });
      return null;
    }`,
    `${IMPORT}class Props {
      build() { this.mesh = new BatchedMesh(10, 100, 300, material); }
      tick() { this.mesh.setMatrixAt(0, m); }
    }`,
    // A write of new BatchedMesh() to the same ref, resolved through scope.
    `${IMPORT}function Props() {
      const ref = useRef(null);
      useEffect(() => { ref.current = new BatchedMesh(10, 100, 300, material); }, []);
      useFrame(() => { ref.current.setMatrixAt(0, m); });
      return null;
    }`,
    `${IMPORT}class Props {
      mesh = new THREE.BatchedMesh(10, 100, 300, material);
      tick() { this.mesh.setMatrixAt(0, m); }
    }`,
    // A BatchedMesh in a private field.
    `${IMPORT}class Props {
      #mesh = new BatchedMesh(10, 100, 300, material);
      tick() { this.#mesh.setMatrixAt(0, m); }
    }`,
    `${IMPORT}class Props {
      #mesh;
      build() { this.#mesh = new BatchedMesh(10, 100, 300, material); }
      tick() { this.#mesh.setMatrixAt(0, m); }
    }`,
    // A BatchedMesh field of a parent class in the same file, one and two levels up.
    `${IMPORT}class Base { mesh = new BatchedMesh(10, 100, 300, material); }
    class Props extends Base { tick() { this.mesh.setMatrixAt(0, m); } }`,
    `${IMPORT}class Root { build() { this.mesh = new BatchedMesh(10, 100, 300, material); } }
    class Base extends Root {}
    const Props = class extends Base { tick() { this.mesh.setMatrixAt(0, m); } };`,
    // The parent holds the BatchedMesh and the child only clears the field.
    `${IMPORT}class Base { mesh = new BatchedMesh(10, 100, 300, material); }
    class Props extends Base {
      tick() { this.mesh.setMatrixAt(0, m); }
      dispose() { this.mesh = null; }
    }`,
    // A field typed as a BatchedMesh and filled from somewhere else.
    `${IMPORT}import type { BatchedMesh } from 'three';
    class Props {
      mesh: BatchedMesh;
      constructor(scene: Scene) { this.mesh = scene.getObjectByName('props') as BatchedMesh; }
      tick() { this.mesh.setMatrixAt(0, m); }
    }`,
    // A constructor parameter property typed as a BatchedMesh.
    `${IMPORT}import type { BatchedMesh } from 'three';
    class Props {
      constructor(private readonly mesh: BatchedMesh) {}
      tick() { this.mesh.setMatrixAt(0, m); }
    }`,
    // A hook named after the class, read as an identifier.
    `${IMPORT}function Props() {
      const ref = useBatchedMeshRef();
      useFrame(() => { ref.current.setMatrixAt(0, m); });
      return null;
    }`,
    // An object literal that holds both: the BatchedMesh property is resolved by name.
    `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material), swarm: new InstancedMesh(geometry, material, 10) };
    function update() { meshes.props.setMatrixAt(0, m); }`,
    // Both branches build a BatchedMesh.
    `${IMPORT}const mesh = large ? new BatchedMesh(100, 1000, 3000, material) : new BatchedMesh(10, 100, 300, material);
    function update() { mesh.setMatrixAt(0, m); }`,
    // A variable typed as a BatchedMesh, and one that starts empty.
    `${IMPORT}import type { BatchedMesh } from 'three';
    const mesh: BatchedMesh = scene.getObjectByName('props');
    function update() { mesh.setMatrixAt(0, m); }`,
    `${IMPORT}let mesh = null;
    function build() { mesh ??= new BatchedMesh(10, 100, 300, material); }
    function update() { mesh.setMatrixAt(0, m); }`,
    // A typed parameter of the component around the loop.
    `${IMPORT}import type { BatchedMesh } from 'three';
    function useSpin(mesh: BatchedMesh) { useFrame(() => { mesh.setMatrixAt(0, m); }); }`,
    // The inner block builds its own mesh and writes to it.
    `${IMPORT}const mesh = new InstancedMesh(geometry, material, 10);
    function build() {
      {
        const mesh = new InstancedMesh(geometry, material, 10);
        mesh.setMatrixAt(0, m);
        scene.add(mesh);
      }
    }`,
    // A type that is BatchedMesh itself speaks for values the file cannot read, destructured ones included.
    `${IMPORT}import type { BatchedMesh } from 'three';
    let mesh: BatchedMesh | null = null;
    function load() { [mesh] = pool; }
    function update() { mesh.setMatrixAt(0, m); }`,
    // A ref object typed for it, for .current.
    `${IMPORT}import type { BatchedMesh } from 'three';
    function useProps(ref: RefObject<BatchedMesh>) { useFrame(() => { ref.current.setMatrixAt(0, m); }); }`,
    // The holder is replaced by an object literal that still holds a BatchedMesh there.
    `${IMPORT}let meshes = { props: new BatchedMesh(10, 100, 300, material) };
    function reload() { meshes = { props: new BatchedMesh(10, 100, 300, material) }; }
    function update() { meshes.props.setMatrixAt(0, m); }`,
    // A holder the file cannot read says nothing; the write to the chain decides.
    `${IMPORT}const state = load();
    state.mesh = new BatchedMesh(10, 100, 300, material);
    function update() { state.mesh.setMatrixAt(0, m); }`,
    // Hooks and factories named for the class, as the outermost call.
    `${IMPORT}function Props() {
      const mesh = useBatchedMesh(geometry);
      const other = useBatchedMeshRef();
      const built = createBatchedMesh(countInstances(swarm));
      useFrame(() => { mesh.setMatrixAt(0, m); other.current.setMatrixAt(0, m); built.setMatrixAt(0, m); });
      return null;
    }`,
    // Built in a memo or as state.
    `${IMPORT}function Props() {
      const mesh = useMemo(() => new BatchedMesh(10, 100, 300, material), []);
      const [state] = useState(() => { const built = new BatchedMesh(10, 100, 300, material); return built as BatchedMesh; });
      const ref = useRef(new BatchedMesh(10, 100, 300, material));
      useFrame(() => { mesh.setMatrixAt(0, m); state.setMatrixAt(0, m); ref.current.setMatrixAt(0, m); });
      return null;
    }`,
    // A write through a literal key is read exactly.
    `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
    meshes['props'] = new BatchedMesh(10, 100, 300, material);
    meshes['swarm'] = new InstancedMesh(geometry, material, 10);
    function update() { meshes.props.setMatrixAt(0, m); }`,
    // A computed write to another object says nothing about this holder.
    `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
    function reload(k) { others[k] = new InstancedMesh(geometry, material, 10); const read = meshes[k]; }
    function update() { meshes.props.setMatrixAt(0, m); }`,
    // A ??= onto a path that is known to be empty.
    `${IMPORT}const state = { mesh: null };
    function build() { state.mesh ??= new BatchedMesh(10, 100, 300, material); }
    class Props { build() { this.mesh ??= new BatchedMesh(10, 100, 300, material); } tick() { this.mesh.setMatrixAt(0, m); } }
    function update() { state.mesh.setMatrixAt(0, m); }`,
    // State whose setter is never used.
    `${IMPORT}function Props() {
      const [mesh, setMesh] = useState(() => new BatchedMesh(10, 100, 300, material));
      useFrame(() => { mesh.setMatrixAt(0, m); });
      return null;
    }`,
    // No InstancedMesh anywhere in the file: some other setMatrixAt.
    'function f() { grid.setMatrixAt(0, m); }',
    // Exempt file.
    { code: `${IMPORT}function f() { mesh.setMatrixAt(0, m); }`, filename: '/repo/src/legacy/a.ts', options: [{ allowIn: ['**/legacy/**'] }] },
  ],
  invalid: [
    {
      code: `${IMPORT}useFrame(() => {
        for (let i = 0; i < count; i++) { ref.current.setMatrixAt(i, dummy.matrix); }
      });`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'ref.current' } }],
    },
    {
      // The matrix flag is set, the color flag is not.
      code: `${IMPORT}function recolor() {
        mesh.setMatrixAt(0, m);
        mesh.setColorAt(0, c);
        mesh.instanceMatrix.needsUpdate = true;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setColorAt', attribute: 'instanceColor', receiver: 'mesh' } }],
    },
    {
      // R3F JSX names the mesh; reported once per function.
      code: `function Grid() {
        const ref = useRef();
        useLayoutEffect(() => {
          for (let i = 0; i < 10; i++) ref.current.setMatrixAt(i, m);
          ref.current.setMatrixAt(10, m);
        }, [layout]);
        return <instancedMesh ref={ref} args={[undefined, undefined, 11]} />;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate' }],
    },
    {
      // Another component's ref holds the BatchedMesh; this ref is an InstancedMesh.
      code: `${IMPORT}function Batches() {
        const ref = useRef(null);
        useEffect(() => { ref.current = new BatchedMesh(10, 100, 300, material); }, []);
        return null;
      }
      function Grid() {
        const ref = useRef(null);
        useFrame(() => { ref.current.setMatrixAt(0, m); });
        return <instancedMesh ref={ref} args={[undefined, undefined, 1]} />;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'ref.current' } }],
    },
    {
      // myref holds the BatchedMesh, ref does not.
      code: `${IMPORT}function Grid() {
        const myref = useRef(null);
        const ref = useRef(null);
        useEffect(() => { myref.current = new BatchedMesh(10, 100, 300, material); }, []);
        useFrame(() => { ref.current.setMatrixAt(0, m); });
        return <instancedMesh ref={ref} args={[undefined, undefined, 1]} />;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'ref.current' } }],
    },
    {
      // Another class's this.mesh is a BatchedMesh; the local mesh is not.
      code: `${IMPORT}class Batches {
        build() { this.mesh = new BatchedMesh(10, 100, 300, material); }
      }
      const mesh = new InstancedMesh(geometry, material, 10);
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A class whose own this.mesh is an InstancedMesh, next to a class with a BatchedMesh.
      code: `${IMPORT}class Batches {
        build() { this.mesh = new BatchedMesh(10, 100, 300, material); }
      }
      class Swarm {
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A conditional that mixes the two types is unknown.
      code: `${IMPORT}const mesh = batched ? new BatchedMesh(10, 100, 300, material) : new InstancedMesh(geometry, material, 10);
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // An object literal that holds both: the InstancedMesh property is resolved by name.
      code: `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material), swarm: new InstancedMesh(geometry, material, 10) };
      function update() { meshes.swarm.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.swarm' } }],
    },
    {
      // One step away: a property the literal does not spell out, and one behind a spread.
      code: `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function update() { meshes.swarm.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.swarm' } }],
    },
    {
      // A spread can fill any property.
      code: `${IMPORT}const meshes = { ...defaults, props: new BatchedMesh(10, 100, 300, material) };
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // A ref typed as either mesh.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      function Grid() {
        const ref = useRef<BatchedMesh | InstancedMesh>(null!);
        useFrame(() => { ref.current.setMatrixAt(0, m); });
        return null;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'ref.current' } }],
    },
    {
      // A string that names the class says nothing about the value.
      code: `${IMPORT}const mesh = scene.getObjectByName('BatchedMesh');
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // Declared as a BatchedMesh, then replaced by an InstancedMesh.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      mesh = new InstancedMesh(geometry, material, 10);
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // Declared as a BatchedMesh, then replaced by a value the file says nothing about.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function swap() { mesh = pool.pop(); }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A name that only contains the class name is not a call that builds one.
      code: `${IMPORT}const mesh = pick(defaultBatchedMeshes, swarm);
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // An inner block's own mesh is built there; the outer one is not.
      code: `${IMPORT}const mesh = new InstancedMesh(geometry, material, 10);
      function update() {
        { const mesh = new InstancedMesh(geometry, material, 10); scene.add(mesh); }
        mesh.setMatrixAt(0, m);
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // An inner block's own mesh is returned; the outer one is not.
      code: `${IMPORT}const mesh = new InstancedMesh(geometry, material, 10);
      function update(ready) {
        if (ready) { const mesh = find(); return mesh; }
        mesh.setMatrixAt(0, m);
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A nested class builds its own this.mesh.
      code: `${IMPORT}class Swarm {
        tick() {
          class Trail { build() { this.mesh = new InstancedMesh(geometry, material, 10); } }
          this.mesh.setMatrixAt(0, m);
        }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A private field is not the public field of the same name.
      code: `${IMPORT}class Swarm {
        #mesh = new BatchedMesh(10, 100, 300, material);
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A private field of another class.
      code: `${IMPORT}class Props { #mesh = new BatchedMesh(10, 100, 300, material); }
      class Swarm {
        #mesh;
        tick() { this.#mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.#mesh' } }],
    },
    {
      // A parent's private field is not inherited.
      code: `${IMPORT}class Base { #mesh = new BatchedMesh(10, 100, 300, material); }
      class Swarm extends Base {
        #mesh;
        tick() { this.#mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.#mesh' } }],
    },
    {
      // The child declares its own InstancedMesh over the parent's BatchedMesh.
      code: `${IMPORT}class Base { mesh = new BatchedMesh(10, 100, 300, material); }
      class Swarm extends Base {
        mesh = new InstancedMesh(geometry, material, 10);
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // The child refills the parent's field with a value the file says nothing about.
      code: `${IMPORT}class Base { mesh = new BatchedMesh(10, 100, 300, material); }
      class Swarm extends Base {
        swap() { this.mesh = this.pool.pop(); }
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A constructor parameter property of another type, or of none.
      code: `${IMPORT}class Swarm {
        constructor(private readonly mesh: InstancedMesh, private readonly props) {}
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A parent class from another module is unknown.
      code: `${IMPORT}import { Base } from './base';
      class Swarm extends Base { tick() { this.mesh.setMatrixAt(0, m); } }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A sibling class with a BatchedMesh field is not a parent.
      code: `${IMPORT}class Props { mesh = new BatchedMesh(10, 100, 300, material); }
      class Base {}
      class Swarm extends Base { tick() { this.mesh.setMatrixAt(0, m); } }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A destructuring write replaces the mesh with a value the file cannot read.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function swap() { [mesh] = pool; }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // The same through an object pattern, a default and a rest element.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function swap() { ({ mesh } = next()); }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // Destructured with a default.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function swap() { [mesh = fallback] = pool; }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A loop variable takes every value of the collection.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function update() { for (mesh of swarms) { mesh.setMatrixAt(0, m); } }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A for-of declaration is not an empty declaration.
      code: `${IMPORT}function update() { for (const mesh of swarms) { mesh.current = new BatchedMesh(10, 100, 300, material); mesh.current.setMatrixAt(0, m); } for (const one of swarms) { one.setMatrixAt(0, m); } }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'one' } }],
    },
    {
      // A compound write is not a value the check can read.
      code: `${IMPORT}let mesh = new BatchedMesh(10, 100, 300, material);
      function swap() { mesh &&= pool.pop(); }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // The holder is replaced by an object literal with an InstancedMesh there.
      code: `${IMPORT}let meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function reload() { meshes = { props: new InstancedMesh(geometry, material, 10) }; }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // The holder is replaced by a value the file cannot read.
      code: `${IMPORT}let meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function reload() { meshes = load(); }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // A write to the middle of the chain replaces what is under it.
      code: `${IMPORT}const state = { meshes: { props: new BatchedMesh(10, 100, 300, material) } };
      function reload() { state.meshes = load(); }
      function update() { state.meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'state.meshes.props' } }],
    },
    {
      // The holder is destructured into.
      code: `${IMPORT}let meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function reload() { [meshes] = pool; }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // One step further: Object.assign fills the holder.
      code: `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function reload() { Object.assign(meshes, load()); }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // One step further: an alias of the holder can be written through.
      code: `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
      const holder = meshes;
      function reload() { holder.props = new InstancedMesh(geometry, material, 10); }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // A ref whose .current is deleted or destructured into.
      code: `${IMPORT}function Grid() {
        const ref = useRef(null);
        useEffect(() => { ref.current = new BatchedMesh(10, 100, 300, material); ({ current: ref.current } = other); }, []);
        useFrame(() => { ref.current.setMatrixAt(0, m); });
        return null;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'ref.current' } }],
    },
    {
      // A class field destructured into.
      code: `${IMPORT}class Swarm {
        mesh = new BatchedMesh(10, 100, 300, material);
        swap() { [this.mesh] = pool; }
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A class field that is a loop variable.
      code: `${IMPORT}class Swarm {
        mesh = new BatchedMesh(10, 100, 300, material);
        tick() { for (this.mesh of this.swarms) this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A class field under a holder that is replaced.
      code: `${IMPORT}class Swarm {
        build() { this.parts = { mesh: new BatchedMesh(10, 100, 300, material) }; }
        swap() { this.parts = load(); }
        tick() { this.parts.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.parts.mesh' } }],
    },
    {
      // Object.assign(this, ...) can fill any field.
      code: `${IMPORT}class Swarm {
        mesh = new BatchedMesh(10, 100, 300, material);
        constructor(options) { Object.assign(this, options); }
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // An alias of this can be written through.
      code: `${IMPORT}class Swarm {
        mesh = new BatchedMesh(10, 100, 300, material);
        swap() { const self = this; self.mesh = new InstancedMesh(geometry, material, 10); }
        tick() { this.mesh.setMatrixAt(0, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
    {
      // A predicate named after the class is not a factory.
      code: `${IMPORT}const mesh = scene.children.find((child) => !isBatchedMesh(child));
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A call named after the class inside the arguments says nothing about the value.
      code: `${IMPORT}const swarm = makeSwarm(countBatchedMeshInstances(props), createBatchedMesh());
      function update() { swarm.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'swarm' } }],
    },
    {
      // Names that contain the class name but are not a hook or factory for it.
      code: `${IMPORT}const a = getBatchedMeshSibling();
      const b = createBatchedMeshFallback();
      const c = useInstancedOrBatchedMesh();
      function update() { a.setMatrixAt(0, m); }
      function updateB() { b.setMatrixAt(0, m); }
      function updateC() { c.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A ref hook answers for .current only, a value hook for the value only.
      code: `${IMPORT}function Grid() {
        const ref = useBatchedMeshRef();
        const mesh = useBatchedMesh();
        useFrame(() => { ref.setMatrixAt(0, m); });
        useEffect(() => { mesh.current.setMatrixAt(0, m); });
        return null;
      }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // The class named inside the initialiser, not built by it.
      code: `${IMPORT}const mesh = scene.children.find((child) => !(child instanceof BatchedMesh));
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A type that only mentions the class.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      const mesh: Exclude<AnyMesh, BatchedMesh> = pick();
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // A union with another class, a generic holder and an array.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      const a: BatchedMesh | Mesh = pick();
      const b: Maybe<BatchedMesh> = pick();
      const c: BatchedMesh[] = pick();
      function update() { a.setMatrixAt(0, m); }
      function updateB() { b.setMatrixAt(0, m); }
      function updateC() { c.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A ref type answers for .current only, and a plain type for the value only.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      function useGrid(ref: RefObject<BatchedMesh>, holder: BatchedMesh, list: RefObject<BatchedMesh[]>) {
        useEffect(() => { ref.other.setMatrixAt(0, m); });
        useLayoutEffect(() => { holder.current.setMatrixAt(0, m); });
        useInsertionEffect(() => { list.current.setMatrixAt(0, m); });
      }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // An annotation does not overrule an initialiser or a write that is an InstancedMesh.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      const mesh: BatchedMesh = new InstancedMesh(geometry, material, 10);
      let other: BatchedMesh = pick();
      other = new InstancedMesh(geometry, material, 10);
      function update() { mesh.setMatrixAt(0, m); }
      function updateOther() { other.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A cast does not overrule an InstancedMesh either, in a variable or a class field.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      const mesh = new InstancedMesh(geometry, material, 10) as unknown as BatchedMesh;
      class Swarm {
        mesh: BatchedMesh = new InstancedMesh(geometry, material, 10);
        tick() { this.mesh.setMatrixAt(0, m); }
      }
      function update() { mesh.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A cast to another type, and a cast of the holder.
      code: `${IMPORT}import type { BatchedMesh } from 'three';
      const mesh = pick() as Exclude<AnyMesh, BatchedMesh>;
      const meshes = load() as BatchedMesh;
      function update() { mesh.setMatrixAt(0, m); }
      function updateHolder() { meshes.props.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A memo or state whose function can return an InstancedMesh.
      code: `${IMPORT}function Grid() {
        const mesh = useMemo(() => { if (small) return new BatchedMesh(10, 100, 300, material); return new InstancedMesh(geometry, material, 10); }, []);
        const [state] = useState(() => load());
        useFrame(() => { mesh.setMatrixAt(0, m); });
        useEffect(() => { state.setMatrixAt(0, m); });
        return null;
      }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A computed key can be any member of the holder.
      code: `${IMPORT}const meshes = { props: new BatchedMesh(10, 100, 300, material) };
      function reload(k) { meshes[k] = new InstancedMesh(geometry, material, 10); }
      function update() { meshes.props.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'meshes.props' } }],
    },
    {
      // The same on this, on a prefix of a longer chain, and as a delete.
      code: `${IMPORT}class Swarm {
        mesh = new BatchedMesh(10, 100, 300, material);
        swap(k) { this[k] = pool.pop(); }
        tick() { this.mesh.setMatrixAt(0, m); }
      }
      const state = { meshes: { props: new BatchedMesh(10, 100, 300, material) } };
      function drop(k) { delete state[k]; }
      function update() { state.meshes.props.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // An opaque side of ?? or || may hold anything at that path.
      code: `${IMPORT}const state = cached ?? { mesh: new BatchedMesh(10, 100, 300, material) };
      const other = cached || { mesh: new BatchedMesh(10, 100, 300, material) };
      function update() { state.mesh.setMatrixAt(0, m); }
      function updateOther() { other.mesh.setMatrixAt(0, m); }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A ??= onto a holder the file cannot read keeps whatever was there.
      code: `${IMPORT}const state = load();
      function build() { state.mesh ??= new BatchedMesh(10, 100, 300, material); }
      function update() { state.mesh.setMatrixAt(0, m); }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'state.mesh' } }],
    },
    {
      // The same through a parameter, and with ||=.
      code: `${IMPORT}function useGrid(state) {
        useEffect(() => { state.mesh ||= new BatchedMesh(10, 100, 300, material); });
        useLayoutEffect(() => { state.mesh.setMatrixAt(0, m); });
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'state.mesh' } }],
    },
    {
      // State whose setter is used can hold anything.
      code: `${IMPORT}function Grid() {
        const [mesh, setMesh] = useState(() => new BatchedMesh(10, 100, 300, material));
        const swap = () => setMesh(new InstancedMesh(geometry, material, 10));
        useFrame(() => { mesh.setMatrixAt(0, m); });
        return null;
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'mesh' } }],
    },
    {
      // One step further: the setter handed on, or more of the tuple taken.
      code: `${IMPORT}function Grid() {
        const [mesh, setMesh] = useState(() => new BatchedMesh(10, 100, 300, material));
        const [other, ...rest] = useState(() => new BatchedMesh(10, 100, 300, material));
        register(setMesh);
        useFrame(() => { mesh.setMatrixAt(0, m); });
        useEffect(() => { other.setMatrixAt(0, m); });
        return null;
      }`,
      errors: Array.from({ length: 2 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A negated or prefixed hook name is not the hook.
      code: `${IMPORT}function Grid() {
        const a = useNonBatchedMesh();
        const b = usePropsBatchedMeshRef();
        const c = useBatchedMeshes();
        useFrame(() => { a.setMatrixAt(0, m); });
        useEffect(() => { b.current.setMatrixAt(0, m); });
        useLayoutEffect(() => { c.setMatrixAt(0, m); });
        return null;
      }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'missingNeedsUpdate' as const })),
    },
    {
      // A class that never sets the flag.
      code: `${IMPORT}class Swarm {
        tick() { for (let i = 0; i < 10; i++) this.mesh.setMatrixAt(i, m); }
      }`,
      errors: [{ messageId: 'missingNeedsUpdate', data: { method: 'setMatrixAt', attribute: 'instanceMatrix', receiver: 'this.mesh' } }],
    },
  ],
}));

ruleTester.run('instanced-mesh-needs-update outside three.js files', instancedMeshNeedsUpdateRule, {
  valid: ['// an InstancedMesh-like API from another engine\nfunction f() { mesh.setMatrixAt(0, m); }'],
  invalid: [],
});
