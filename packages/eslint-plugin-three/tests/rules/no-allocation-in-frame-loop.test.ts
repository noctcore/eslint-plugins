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
    useFrame(() => { offset.copy(mesh.current.position).add(step); });`,
    // clone() outside the loop.
    `${R3F}const start = camera.position.clone();
    function Box() { const home = useMemo(() => mesh.position.clone(), []); useFrame(() => {}); return null; }`,
    // clone() under a condition: a snapshot taken when something happens.
    `${R3F}useFrame(() => { if (pressed) start.current = camera.position.clone(); });`,
    `${R3F}useFrame(() => { const from = dragging ? mesh.current.position.clone() : origin; });`,
    `${R3F}useFrame(() => { moved && history.push(mesh.current.quaternion.clone()); });`,
    `${R3F}useFrame(() => { switch (phase) { case 1: saved = mesh.current.matrixWorld.clone(); } });`,
    // clone() as a once-only initialisation, also at the start of a chain.
    `${R3F}useFrame(() => { home.current ??= mesh.current.position.clone(); });`,
    `${R3F}useFrame(() => { home.current ??= mesh.current.position.clone().add(step).normalize(); });`,
    `${R3F}useFrame(() => { if (home.current) return; home.current = mesh.current.position.clone().setY(0); });`,
    // A clone() the rule cannot place: another field, a bare name, a call result, an argument.
    `${R3F}useFrame(() => { const a = velocity.clone(); const b = state.target.clone(); const c = position.clone(); });`,
    `${R3F}useFrame(() => { const a = pick().position.clone(); const b = items[i].position.clone(); });`,
    `${R3F}useFrame(() => { const a = mesh.current.position.clone(true); const b = mesh.current.clone(); });`,
    `${R3F}useFrame(() => { const a = mesh.current.position.copy(other); const b = clone(mesh.current.position); });`,
    // A helper declared inside the loop is not run by it.
    `${R3F}useFrame(() => { const snapshot = () => mesh.current.position.clone(); register(snapshot); });`,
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
      code: `${R3F}useFrame(() => { const target = mesh.current.position.clone().add(offset); });`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.current.position' } }],
    },
    {
      code: `${R3F}useFrame(({ camera }) => { const q = camera.quaternion.clone(); const e = this.pivot.rotation.clone(); });`,
      errors: [
        { messageId: 'cloneAllocation', data: { receiver: 'camera.quaternion' } },
        { messageId: 'cloneAllocation', data: { receiver: 'this.pivot.rotation' } },
      ],
    },
    {
      // Every field the rule reads, through `?.` and `!`.
      code: `${R3F}useFrame(() => {
        use(a.scale.clone(), a.up.clone(), a.matrix.clone(), a.matrixWorld.clone());
        use(cam.matrixWorldInverse.clone(), cam.projectionMatrix.clone(), cam.projectionMatrixInverse.clone());
        use(ref.current!.position.clone(), ref.current?.position.clone());
      });`,
      errors: Array.from({ length: 9 }, () => ({ messageId: 'cloneAllocation' as const })),
    },
    {
      // In the other loop kinds, and in an inline callback of the loop.
      code: `${VANILLA}renderer.setAnimationLoop(() => { controls.target.copy(player.position.clone().setY(1)); });`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'player.position' } }],
    },
    {
      code: `${VANILLA}function animate() {
        requestAnimationFrame(animate);
        meshes.forEach((mesh) => { trail.push(mesh.position.clone()); });
      }`,
      errors: [{ messageId: 'cloneAllocation', data: { receiver: 'mesh.position' } }],
    },
    {
      // After an early return that only guards a missing ref, the call still runs every frame.
      code: `${R3F}useFrame(() => { if (!mesh.current) return; const p = mesh.current.position.clone(); });`,
      errors: [{ messageId: 'cloneAllocation' }],
    },
    {
      // A fallback that is not stored back, and a guard on another target.
      code: `${R3F}useFrame(() => { home.current = other.current ?? mesh.current.position; const p = mesh.current.position.clone(); });`,
      errors: [{ messageId: 'cloneAllocation' }],
    },
    {
      // One step after a lazy chain: the clone is an argument, not the stored value.
      code: `${R3F}useFrame(() => { home.current ??= origin.add(mesh.current.position.clone()); });`,
      errors: [{ messageId: 'cloneAllocation' }],
    },
    {
      // Next to an allocation the rule already reports.
      code: `${R3F}useFrame(() => { const d = new THREE.Vector3().subVectors(a.position.clone(), b.position); });`,
      errors: [{ messageId: 'mathAllocation' }, { messageId: 'cloneAllocation' }],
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
