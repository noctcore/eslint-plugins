import { ruleTester } from '@noctcore/eslint-test-utils';

import { instancedMeshBoundingSphereRule } from '../../src/rules/instanced-mesh-bounding-sphere';

const R3F = "import type { InstancedMesh } from 'three';\nimport { useFrame } from '@react-three/fiber';\n";
const VANILLA = "import { InstancedMesh, Object3D } from 'three';\n";
const TSX = 'src/Swarm.tsx';

/** An R3F component that moves its instances every frame; `extra` goes after the writes, `props` on the mesh. */
const swarm = (extra = '', props = ''): string => `${R3F}function Swarm({ boids }) {
  const ref = useRef<InstancedMesh>(null!);
  useFrame(() => {
    boids.forEach((boid, i) => { dummy.position.copy(boid.position); dummy.updateMatrix(); ref.current.setMatrixAt(i, dummy.matrix); });
    ref.current.instanceMatrix.needsUpdate = true;
    ${extra}
  });
  return <instancedMesh ref={ref} args={[undefined, undefined, boids.length]} ${props} />;
}`;

ruleTester.run('instanced-mesh-bounding-sphere', instancedMeshBoundingSphereRule, {
  valid: [
    // The fixes: recompute the sphere, or turn culling off.
    { code: swarm('ref.current.computeBoundingSphere();'), filename: TSX },
    { code: swarm('', 'frustumCulled={false}'), filename: TSX },
    `${VANILLA}const mesh = new InstancedMesh(geometry, material, 100);
    mesh.frustumCulled = false;
    renderer.setAnimationLoop(() => { for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrices[i]); mesh.instanceMatrix.needsUpdate = true; });`,
    // A sphere set by hand covers the whole volume.
    `${VANILLA}const mesh = new InstancedMesh(geometry, material, 100);
    mesh.boundingSphere = new Sphere(center, 500);
    renderer.setAnimationLoop(() => { mesh.setMatrixAt(0, m); });`,
    // Any mention in the file counts, whichever mesh it is for.
    { code: `${swarm()}\nfunction Other() { return <instancedMesh frustumCulled={false} />; }`, filename: TSX },
    // Writes outside a frame loop: placed once, or on an event.
    {
      code: `${R3F}function Grid({ cells }) {
        const ref = useRef<InstancedMesh>(null!);
        useLayoutEffect(() => { cells.forEach((cell, i) => ref.current.setMatrixAt(i, cell.matrix)); ref.current.instanceMatrix.needsUpdate = true; }, [cells]);
        return <instancedMesh ref={ref} args={[undefined, undefined, cells.length]} />;
      }`,
      filename: TSX,
    },
    `${VANILLA}function build() { const mesh = new InstancedMesh(geometry, material, 10); for (let i = 0; i < 10; i++) mesh.setMatrixAt(i, m); return mesh; }`,
    // A one-shot requestAnimationFrame is not a loop.
    `${VANILLA}const mesh = new InstancedMesh(geometry, material, 10);
    requestAnimationFrame(() => { mesh.setMatrixAt(0, m); });`,
    // A helper the loop calls is not read.
    `${VANILLA}const mesh = new InstancedMesh(geometry, material, 10);
    function place() { mesh.setMatrixAt(0, m); }
    renderer.setAnimationLoop(() => { place(); });`,
    // The mesh comes from elsewhere: its owner may handle culling.
    {
      code: `${R3F}function useSwarm(ref) { useFrame(() => { ref.current.setMatrixAt(0, m); }); }
      const Scene = () => <instancedMesh />;`,
      filename: TSX,
    },
    {
      code: `${R3F}function Swarm({ meshRef }) { useFrame(() => { meshRef.current.setMatrixAt(0, m); }); return <instancedMesh ref={meshRef} />; }`,
      filename: TSX,
    },
    `${VANILLA}import { swarm } from './swarm';
    const other = new InstancedMesh(geometry, material, 10);
    renderer.setAnimationLoop(() => { swarm.setMatrixAt(0, m); });`,
    `${VANILLA}const other = new InstancedMesh(geometry, material, 10);
    renderer.setAnimationLoop(() => { globalSwarm.setMatrixAt(0, m); getSwarm().setMatrixAt(0, m); });`,
    // The file names InstancedMesh but creates none.
    `${R3F}function useSpin(scene) { const mesh = scene.getObjectByName('swarm') as InstancedMesh; useFrame(() => { mesh.setMatrixAt(0, m); }); }`,
    // A BatchedMesh is not what the rule is about.
    `${VANILLA}const batchedMesh = new BatchedMesh(10, 100, 300, material);
    const other = new InstancedMesh(geometry, material, 10);
    renderer.setAnimationLoop(() => { batchedMesh.setMatrixAt(0, m); });`,
    `${VANILLA}const props = new BatchedMesh(10, 100, 300, material);
    const other = new InstancedMesh(geometry, material, 10);
    renderer.setAnimationLoop(() => { props.setMatrixAt(0, m); });`,
    // setColorAt() moves nothing.
    `${VANILLA}const mesh = new InstancedMesh(geometry, material, 10);
    renderer.setAnimationLoop(() => { mesh.setColorAt(0, color); mesh.instanceColor.needsUpdate = true; });`,
    // Exempt file.
    { code: swarm(), filename: '/repo/src/demos/Swarm.tsx', options: [{ allowIn: ['**/demos/**'] }] },
  ],
  invalid: [
    {
      code: swarm(),
      filename: TSX,
      errors: [{ messageId: 'staleBoundingSphere', data: { receiver: 'ref.current' } }],
    },
    {
      // Vanilla three.js, reported once per loop and mesh.
      code: `${VANILLA}const mesh = new InstancedMesh(geometry, material, 100);
      scene.add(mesh);
      renderer.setAnimationLoop(() => {
        for (let i = 0; i < 100; i++) { mesh.setMatrixAt(i, matrices[i]); }
        mesh.setMatrixAt(0, first);
        mesh.instanceMatrix.needsUpdate = true;
      });`,
      errors: [{ messageId: 'staleBoundingSphere', data: { receiver: 'mesh' } }],
    },
    {
      // A self-scheduling loop in a class, with a namespace import.
      code: `import * as THREE from 'three';
      class Swarm {
        mesh = new THREE.InstancedMesh(geometry, material, 100);
        tick = () => {
          requestAnimationFrame(this.tick);
          this.boids.forEach((boid, i) => this.mesh.setMatrixAt(i, boid.matrix));
          this.mesh.instanceMatrix.needsUpdate = true;
        };
      }`,
      errors: [{ messageId: 'staleBoundingSphere', data: { receiver: 'this.mesh' } }],
    },
    {
      // Two meshes in one loop are two reports.
      code: `${R3F}function Cars({ cars }) {
        const bodies = useRef<InstancedMesh>(null!);
        const cabins = useRef<InstancedMesh>(null!);
        useFrame(() => { cars.forEach((car, i) => { bodies.current.setMatrixAt(i, car.body); cabins.current.setMatrixAt(i, car.cabin); }); });
        return <><instancedMesh ref={bodies} /><instancedMesh ref={cabins} /></>;
      }`,
      filename: TSX,
      errors: [
        { messageId: 'staleBoundingSphere', data: { receiver: 'bodies.current' } },
        { messageId: 'staleBoundingSphere', data: { receiver: 'cabins.current' } },
      ],
    },
    {
      // A word that only contains one of the names does not count as handling culling.
      code: `${VANILLA}const mesh = new InstancedMesh(geometry, material, 100);
      const isFrustumCulledByDefault = true;
      renderer.setAnimationLoop(() => { mesh.setMatrixAt(0, m); });`,
      errors: [{ messageId: 'staleBoundingSphere' }],
    },
    {
      // Next to a BatchedMesh, only the InstancedMesh is reported.
      code: `${VANILLA}const props = new BatchedMesh(10, 100, 300, material);
      const swarm = new InstancedMesh(geometry, material, 10);
      renderer.setAnimationLoop(() => { props.setMatrixAt(0, m); swarm.setMatrixAt(0, m); });`,
      errors: [{ messageId: 'staleBoundingSphere', data: { receiver: 'swarm' } }],
    },
  ],
});

ruleTester.run('instanced-mesh-bounding-sphere outside three.js files', instancedMeshBoundingSphereRule, {
  valid: ['// an InstancedMesh-like API from another engine\nconst mesh = new InstancedMesh();\nfunction tick() { requestAnimationFrame(tick); mesh.setMatrixAt(0, m); }'],
  invalid: [],
});
