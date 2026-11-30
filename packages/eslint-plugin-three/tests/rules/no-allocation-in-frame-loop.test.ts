import { ruleTester } from '@noctcore/eslint-test-utils';

import { noAllocationInFrameLoopRule } from '../../src/rules/no-allocation-in-frame-loop';

const R3F = "import * as THREE from 'three';\nimport { useFrame } from '@react-three/fiber';\n";
const VANILLA = "import { Vector3, Color, BoxGeometry } from 'three';\n";

ruleTester.run('no-allocation-in-frame-loop', noAllocationInFrameLoopRule, {
  valid: [
    // The fix: hoisted to module scope and reused.
    `${R3F}const target = new THREE.Vector3(0, 1, 0);
    function Box() {
      useFrame(() => { mesh.current.position.lerp(target, 0.1); });
      return null;
    }`,
    // Built in a ref or memo, outside the loop.
    `${R3F}function Box() {
      const v = useMemo(() => new THREE.Vector3(), []);
      useFrame(() => { v.set(0, 1, 0); });
      return null;
    }`,
    // Lazy initialisation runs once.
    `${R3F}useFrame(() => { tmp.current ??= new THREE.Vector3(); tmp.current.set(1, 2, 3); });`,
    `${R3F}useFrame(() => { if (!tmp.current) tmp.current = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { cache.v = cache.v ?? new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { cache.v ||= new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { if (tmp.current == null) { tmp.current = new THREE.Vector3(); } });`,
    `${R3F}useFrame(() => { if (tmp.current) use(tmp.current); else tmp.current = new THREE.Vector3(); });`,
    // Lazy initialisation behind an early return: the gate's probe.
    `${R3F}useFrame(() => { if (v.current) return; v.current = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { if (v.current !== null) return; v.current = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { if (paused || v.current) return; v.current = new THREE.Vector3(); });`,
    // A typeof guard reads as unset.
    `${R3F}useFrame(() => { if (typeof cache.v === 'undefined') cache.v = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { if ('undefined' === typeof cache.v) { cache.v = new THREE.Vector3(); } });`,
    `${R3F}useFrame(() => { if (typeof v.current !== 'undefined') return; v.current = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { if (typeof cache.v != 'undefined') use(cache.v); else cache.v = new THREE.Vector3(); });`,
    // An early return inside a bare block runs before what follows the block.
    `${R3F}useFrame(() => { { if (v.current) return; } v.current = new THREE.Vector3(); });`,
    `${R3F}useFrame(() => { { { if (v.current) { log(); { return; } } } } v.current = new THREE.Vector3(); });`,
    // A private field guarded by its own name.
    `${VANILLA}class Spin {
      #v;
      tick() { requestAnimationFrame(this.tick); if (!this.#v) this.#v = new Vector3(); }
    }`,
    // An emptying on another pass: a branch that returns before the initialisation.
    `${R3F}useFrame(() => { if (!dragging) { start.current = null; return; } start.current ??= new THREE.Vector3(); });`,
    // An emptying under a branch after the write, or behind a return, is not on the straight-line path.
    `${R3F}useFrame(() => { if (!cache.v) cache.v = new THREE.Vector3(); if (done) cache.v = undefined; });`,
    `${R3F}useFrame(() => { if (!cache.v) { cache.v = new THREE.Vector3(); return; } cache.v = null; });`,
    `${R3F}useFrame(() => { cache.v = null; cache.v ??= new THREE.Vector3(); });`,
    // A holder created once in any of its three spellings.
    `${R3F}useFrame(() => { obj.userData.v ??= new THREE.Vector3(); obj.userData = obj.userData ?? {}; });`,
    `${R3F}useFrame(() => { obj.userData = obj.userData || {}; obj.userData.v ??= new THREE.Vector3(); obj.userData ??= {}; });`,
    // Emptying another target, or the same one from a nested function, proves nothing.
    `${R3F}useFrame(() => { v.current ??= new THREE.Vector3(); other.current = null; onDone(() => { v.current = null; }); });`,
    // A holder that is itself created once.
    `${R3F}useFrame(() => { if (!state.cache) state.cache = {}; state.cache.v ??= new THREE.Vector3(); });`,
    // A target written with a new value, not emptied.
    `${R3F}useFrame(() => { v.current ??= new THREE.Vector3(); if (swap) v.current = spare; });`,
    // A local class that shadows the import inside the loop.
    `${VANILLA}function animate() { class Vector3 {} requestAnimationFrame(animate); use(new Vector3()); }`,
    `${R3F}useFrame(() => { const THREE = engine; use(new THREE.Vector3()); });`,
    // A re-export of three.js the file names in extraModules, used outside the loop.
    {
      code: "import { Vector3, useFrame } from '@acme/engine';\nconst v = new Vector3();\nuseFrame(() => { v.set(0, 1, 0); });",
      options: [{ extraModules: ['@acme/engine'] }],
    },
    // A one-shot requestAnimationFrame is not a loop.
    `${VANILLA}requestAnimationFrame(() => { camera.position.copy(new Vector3(0, 0, 5)); });`,
    // A loop that does not reschedule itself by name.
    `${VANILLA}function step() { const v = new Vector3(); }\nrequestAnimationFrame(other);`,
    // A useFrame not imported from R3F.
    "import { Vector3 } from 'three';\nuseFrame(() => { const v = new Vector3(); });",
    // A local class with a three.js name.
    `import { useFrame } from '@react-three/fiber';\nclass Vector3 {}\nuseFrame(() => { const v = new Vector3(); });`,
    // Not a math or resource class.
    `${R3F}useFrame(() => { const m = new Map(); const g = new THREE.Group(); });`,
    // A helper declared inside the loop is not run by it.
    `${R3F}useFrame(() => { function later() { return new THREE.Vector3(); } register(later); });`,
    // Outside the loop in the same component.
    `${R3F}function Box() { const onClick = () => new THREE.Vector3(); useFrame(() => {}); return null; }`,
    // clone(): the fix, one object filled with copy().
    `${R3F}const offset = new THREE.Vector3();
    function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { offset.copy(mesh.current.position).add(step); }); return null; }`,
    // clone() outside the loop.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); const start = useMemo(() => mesh.current.position.clone(), []); useFrame(() => {}); return null; }`,
    // clone() under a condition: a snapshot taken when something happens.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(({ camera }) => { if (pressed) start.current = camera.position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const from = dragging ? mesh.current.position.clone() : origin; }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { moved && history.push(mesh.current.quaternion.clone()); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { switch (phase) { case 1: saved = mesh.current.matrixWorld.clone(); } }); return null; }`,
    // The same condition written as an early return, alone or beside an existence check.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(({ camera }) => { if (!pressed.current) return; start.current = camera.position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (!mesh.current || paused) return; const p = mesh.current.position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (mesh.current && pressed) { const p = mesh.current.position.clone(); } }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { items.forEach((item) => { if (!item.dirty) return; item.at = mesh.current.position.clone(); }); }); return null; }`,
    // An existence check on another object is a condition like any other.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (!other.current) return; const p = mesh.current.position.clone(); }); return null; }`,
    // In the else branch of an existence check the object is not there.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (mesh.current) spin(); else log(mesh.current.position.clone()); }); return null; }`,
    // clone() as a once-only initialisation, also at the start of a chain.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { home.current ??= mesh.current.position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { home.current ??= mesh.current.position.clone().add(step).normalize(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (home.current) return; home.current = mesh.current.position.clone().setY(0); }); return null; }`,
    // An object the file says nothing about: the field name alone proves nothing.
    `${R3F}useFrame(() => { const a = keys.up.clone(); const b = player.position.clone(); const c = body.current.quaternion.clone(); });`,
    `${R3F}function Box({ mesh, store }) { const untyped = useRef(null); useFrame((state) => { use(mesh.current.position.clone(), store.scale.clone(), untyped.current.position.clone(), state.size.position.clone()); }); return null; }`,
    `${R3F}import { Vec3 } from './physics';\nfunction Box() { const body = useRef<Vec3>(null!); const v = new Vec3(); useFrame(() => { use(body.current.position.clone(), v.position.clone()); }); return null; }`,
    // A typed ref answers for .current only, and a three.js type for the value only.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); const group: THREE.Group = find(); useFrame(() => { use(mesh.position.clone(), mesh.other.position.clone(), group.current.position.clone()); }); return null; }`,
    // A local type that shadows the three.js name.
    `import { Mesh } from 'three';\nimport { useFrame } from '@react-three/fiber';\nfunction Box() { type Mesh = { position: Point }; const mesh = useRef<Mesh>(null!); useFrame(() => { use(mesh.current.position.clone()); }); return null; }`,
    // A clone() the rule cannot place: another field, a bare name, a call result, an argument.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(({ camera }) => { const a = camera.velocity.clone(); const b = camera.clone(); const c = position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const a = pick().position.clone(); const b = meshes[i].position.clone(); }); return null; }`,
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const a = mesh.current.position.clone(true); const b = mesh.current.position.copy(other); }); return null; }`,
    // A helper declared inside the loop is not run by it.
    `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const snapshot = () => mesh.current.position.clone(); register(snapshot); }); return null; }`,
    // Exempt file.
    {
      code: `${R3F}useFrame(() => { const v = new THREE.Vector3(); });`,
      filename: '/repo/src/demos/spin.tsx',
      options: [{ allowIn: ['**/demos/**'] }],
    },
  ],
  invalid: [
    {
      code: `${R3F}function Box() {
        useFrame(() => { mesh.current.position.lerp(new THREE.Vector3(0, 1, 0), 0.1); });
        return null;
      }`,
      errors: [{ messageId: 'mathAllocation', data: { name: 'Vector3' } }],
    },
    {
      // Inside an array callback in the loop.
      code: `${R3F}useFrame(() => { items.forEach((item) => item.color.lerp(new THREE.Color('red'), 0.1)); });`,
      errors: [{ messageId: 'mathAllocation', data: { name: 'Color' } }],
    },
    {
      // Reassigned every frame without a guard.
      code: `${R3F}useFrame(() => { tmp.current = new THREE.Quaternion(); });`,
      errors: [{ messageId: 'mathAllocation', data: { name: 'Quaternion' } }],
    },
    {
      code: `${R3F}useFrame(() => { mesh.current.geometry = new THREE.BoxGeometry(1, 1, 1); });`,
      errors: [{ messageId: 'resourceAllocation', data: { name: 'BoxGeometry' } }],
    },
    {
      // Vanilla: a self-scheduling function.
      code: `${VANILLA}function animate() {
        requestAnimationFrame(animate);
        mesh.position.add(new Vector3(0, 0.01, 0));
        renderer.render(scene, camera);
      }`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${VANILLA}const tick = () => { const c = new Color(0xff0000); window.requestAnimationFrame(tick); };`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${VANILLA}renderer.setAnimationLoop(() => { const v = new Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // By name.
      code: `${VANILLA}function render() { const g = new BoxGeometry(); }\nrenderer.setAnimationLoop(render);`,
      errors: [{ messageId: 'resourceAllocation' }],
    },
    {
      // setAnimationLoop(tick) resolves `tick` through scope: only the passed one is a loop.
      code: `${VANILLA}function start() {
        function tick() { const v = new Vector3(); }
        renderer.setAnimationLoop(tick);
      }
      function other() {
        function tick() { const v = new Vector3(); }
        register(tick);
      }`,
      errors: [{ messageId: 'mathAllocation', line: 3 }],
    },
    {
      // An early return that tests something else does not make it lazy.
      code: `${R3F}useFrame(() => { if (paused) return; v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A test whose text contains the target's name is still another variable.
      code: `${R3F}useFrame(() => { if (dev) return; v = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (myref.current) return; ref.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // The inverted guard runs the allocation on every frame once it is set.
      code: `${R3F}useFrame(() => { if (!r.current) return; r.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (r.current) r.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (paused && v.current) return; v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A fallback whose result is not stored back allocates whenever p.v is unset.
      code: `${R3F}useFrame(() => { const v = p.v || new THREE.Vector3(); v.set(0, 1, 0); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { other.v = cache.v ?? new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // Classes and useFrame from a module in extraModules.
      code: "import { Vector3, useFrame } from '@acme/engine';\nuseFrame(() => { const v = new Vector3(); });",
      options: [{ extraModules: ['@acme/engine'] }],
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: "import * as ENGINE from '@acme/engine/core';\nimport { useFrame } from '@react-three/fiber';\nuseFrame(() => { const v = new ENGINE.Vector3(); });",
      options: [{ extraModules: ['@acme/engine'] }],
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A class method that reschedules itself.
      code: `${VANILLA}class App {
        animate = () => {
          requestAnimationFrame(this.animate);
          this.mesh.position.copy(new Vector3());
        };
        loop() {
          requestAnimationFrame(() => this.loop());
          const v = new Vector3();
        }
      }`,
      errors: [{ messageId: 'mathAllocation' }, { messageId: 'mathAllocation' }],
    },
    {
      // A typeof guard on another name, with the opposite polarity, or against another type.
      code: `${R3F}useFrame(() => { if (typeof other.v === 'undefined') cache.v = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (typeof cache.v !== 'undefined') cache.v = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (typeof cache.v === 'object') cache.v = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (typeof v.current === 'undefined') return; v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A bare block's early return on another name, and one that only runs under a condition.
      code: `${R3F}useFrame(() => { { if (other.current) return; } v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (paused) { if (v.current) return; } v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A bare block that does not end in the return leaves the guard open.
      code: `${R3F}useFrame(() => { if (v.current) { { return; } log(); } v.current = new THREE.Vector3(); });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A private field is not the public field of the same name.
      code: `${VANILLA}class Spin {
        #v;
        tick() { requestAnimationFrame(this.tick); if (!this.v) this.#v = new Vector3(); }
      }`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // clone() of a transform field allocates like `new`.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const target = mesh.current.position.clone().add(offset); }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // The camera and scene React Three Fiber hands out, destructured or read from the state.
      code: `${R3F}function Rig() { useFrame(({ camera, scene: world }) => { use(camera.quaternion.clone(), world.rotation.clone()); }); useFrame((state) => { use(state.camera.position.clone()); }); return null; }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // From useThree(), with and without a selector.
      code: `import { useFrame, useThree } from '@react-three/fiber';\nfunction Rig() { const camera = useThree((state) => state.camera); const { scene } = useThree(); const root = useThree(); useFrame(() => { use(camera.position.clone(), scene.position.clone(), root.camera.up.clone()); }); return null; }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // Built with new, also in a memo, or typed.
      code: `${R3F}const pivot = new THREE.Object3D();\nfunction useRig(target: THREE.Mesh) { const dummy = useMemo(() => new THREE.Object3D(), []); const ref: RefObject<THREE.Group | null> = useRef(null); const made = useRef(new THREE.Group()); useFrame(() => { use(pivot.position.clone(), dummy.matrix.clone(), target.scale.clone(), ref.current.matrixWorld.clone(), made.current.up.clone()); }); return null; }`,
      errors: Array.from({ length: 5 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // A type-only import, a named class and the other loop kinds.
      code: `import type { Mesh, PerspectiveCamera } from 'three';\nlet mesh: Mesh | null = null;\ndeclare const cam: PerspectiveCamera;\nrenderer.setAnimationLoop(() => { controls.target.copy(mesh!.position.clone().setY(1)); });\nfunction animate() { requestAnimationFrame(animate); meshes.forEach(() => { trail.push(cam.projectionMatrix.clone(), cam.matrixWorldInverse.clone(), cam.projectionMatrixInverse.clone()); }); }`,
      errors: Array.from({ length: 4 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // An existence check on the object itself is not a condition: early return, if, && and ?: forms.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (!mesh.current) return; const p = mesh.current.position.clone(); }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // The same inside the check.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (mesh.current) { use(mesh.current.position.clone()); } mesh.current && use(mesh.current.scale.clone()); const r = mesh.current != null ? mesh.current.rotation.clone() : null; }); return null; }`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // An existence check that also fires on something else still runs whenever the object is there.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (mesh.current || force) { use(mesh.current.position.clone()); } }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // One step after an early return: the check sits in the loop, the clone in an inline callback.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { if (!mesh.current) return; items.forEach((item) => { item.at = mesh.current.position.clone(); }); }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // A fallback that is not stored back, and a guard on another target.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { home.current = other.current ?? mesh.current.position; const p = mesh.current.position.clone(); }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // One step after a lazy chain: the clone is an argument, not the stored value.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { home.current ??= origin.add(mesh.current.position.clone()); }); return null; }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      // Next to an allocation the rule already reports.
      code: `${R3F}function Box() { const mesh = useRef<THREE.Mesh>(null!); const home = useRef<THREE.Vector3>(); useFrame(() => { const d = new THREE.Vector3().subVectors(mesh.current.position.clone(), b); }); return null; }`,
      errors: [{ messageId: 'mathAllocation' }, { messageId: 'cloneAllocation' }],
    },
    {
      // A target the loop empties again is initialised on every frame, whatever the guard.
      code: `${R3F}useFrame(() => { if (typeof v.current !== 'undefined') return; v.current = new THREE.Vector3(); use(v.current); v.current = undefined; });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { if (v.current) return; v.current = new THREE.Vector3(); use(v.current); v.current = null; });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      code: `${R3F}useFrame(() => { cache.v ??= new THREE.Vector3(); use(cache.v); delete cache.v; });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // The holder is replaced, which empties everything under it.
      code: `${R3F}useFrame(() => { cache.v ??= new THREE.Vector3(); use(cache.v); cache = {}; });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // After the write on the straight-line path, from inside the guard's own block and a loop.
      code: `${R3F}useFrame(() => { if (!cache.v) { cache.v = new THREE.Vector3(); } for (const x of xs) { use(x); } cache.v = null; });`,
      errors: [{ messageId: 'mathAllocation' }],
    },
    {
      // A local class that shadows the import somewhere else does not hide the import here.
      code: `${VANILLA}function other() { class Vector3 {} return new Vector3(); }\nfunction animate() { requestAnimationFrame(animate); mesh.position.add(new Vector3()); }`,
      errors: [{ messageId: 'mathAllocation' }],
    },
  ],
});

ruleTester.run('no-allocation-in-frame-loop outside three.js files', noAllocationInFrameLoopRule, {
  valid: [
    // No import of three or R3F: some other engine's loop.
    "import { Vector3 } from '@babylonjs/core';\nengine.runRenderLoop(() => {});\nfunction tick() { requestAnimationFrame(tick); const v = new Vector3(); }",
  ],
  invalid: [],
});
