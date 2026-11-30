# `noctcore-three/instanced-mesh-bounding-sphere`

> Instances moved every frame get a fresh bounding sphere, or no culling.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

An `InstancedMesh` is frustum-culled as a whole, against one bounding sphere around all of its
instances. three.js computes that sphere the first time it needs it and never again; its docs for
`InstancedMesh.computeBoundingSphere()` say "You may need to recompute the bounding sphere if an
instance is transformed via `setMatrixAt()`". So the sphere describes where the instances were on
the first frame the mesh was drawn. When they later move out of that volume, and the old sphere
leaves the view, the whole mesh disappears while its instances are still on screen: a trail behind
a car that drives away from the origin, particles that spread, content that scrolls.

There are two fixes. `computeBoundingSphere()` after the writes keeps culling exact and costs one
pass over the instances per frame. `frustumCulled = false` costs nothing per frame and always
draws the mesh, which is the better choice for a few thousand instances that are nearly always in
view.

```tsx bad filename=src/Dust.tsx
import type { InstancedMesh } from 'three';
import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';

export function Dust({ trail }: { trail: Trail }) {
  const ref = useRef<InstancedMesh>(null!);
  useFrame(() => {
    trail.points.forEach((point, i) => ref.current.setMatrixAt(i, point.matrix));
    ref.current.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[undefined, undefined, trail.points.length]} />;
}
```

```tsx good filename=src/Dust.tsx
import type { InstancedMesh } from 'three';
import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';

export function Dust({ trail }: { trail: Trail }) {
  const ref = useRef<InstancedMesh>(null!);
  useFrame(() => {
    trail.points.forEach((point, i) => ref.current.setMatrixAt(i, point.matrix));
    ref.current.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[undefined, undefined, trail.points.length]} frustumCulled={false} />;
}
```

## What it flags

The first `setMatrixAt()` on each mesh in each frame loop, when all of these hold:

- the call runs in a frame loop: the callback of R3F's `useFrame`, the callback of
  `renderer.setAnimationLoop()`, or a function that schedules itself with
  `requestAnimationFrame(name)`, inline callbacks inside it included;
- the file creates an instanced mesh itself (`new InstancedMesh(...)`, `new THREE.InstancedMesh(...)`
  or R3F's `<instancedMesh>`);
- the file mentions none of `computeBoundingSphere`, `boundingSphere` and `frustumCulled`.

```ts bad filename=src/swarm.ts
import { InstancedMesh } from 'three';

const swarm = new InstancedMesh(geometry, material, boids.length);
scene.add(swarm);

renderer.setAnimationLoop(() => {
  boids.forEach((boid, i) => swarm.setMatrixAt(i, boid.matrix));
  swarm.instanceMatrix.needsUpdate = true;
  renderer.render(scene, camera);
});
```

```ts good filename=src/swarm.ts
import { InstancedMesh } from 'three';

const swarm = new InstancedMesh(geometry, material, boids.length);
scene.add(swarm);

renderer.setAnimationLoop(() => {
  boids.forEach((boid, i) => swarm.setMatrixAt(i, boid.matrix));
  swarm.instanceMatrix.needsUpdate = true;
  swarm.computeBoundingSphere();
  renderer.render(scene, camera);
});
```

## What it does not flag

This rule is advice, not proof. Whether instances leave the volume they had on the first frame is
a runtime fact, so a report means "check this mesh", and the rule is built to miss cases instead
of adding doubtful ones:

- Files that import neither `three` (or a `three/*` subpath), `three-stdlib`, an
  `@react-three/*` package nor one of `extraModules`: the rule only runs in three.js code, so
  another engine's API with the same names (a Phaser or Babylon camera) is never read as three.js.
  Only static `import` declarations count: a file that loads three.js only through `import()` or
  `require()` is skipped, which can hide a report but never adds one.
- A file that mentions `computeBoundingSphere`, `boundingSphere` or `frustumCulled` anywhere, even
  for another mesh or in a comment: one mention is read as "the author has dealt with culling",
  and the rule does not check which mesh it was for.
- Writes outside a frame loop: instances placed once in an effect or a builder, or moved from an
  event handler. A helper function that the loop calls is not read either.
- A mesh that reaches the file as a parameter, a prop or an import, and a file that names
  `InstancedMesh` without creating one: the file that owns the mesh may handle culling.
- `BatchedMesh.setMatrixAt()`: the rule is about `InstancedMesh` only, and tells the two apart the
  way [`instanced-mesh-needs-update`](../instanced-mesh-needs-update/) does. `setColorAt()` moves
  nothing and is not read.
- Wrapper components that manage the instances for you and do not call `setMatrixAt()` in your
  code.

The reverse limit matters as much: instances that only spin, pulse or wrap around inside a fixed
volume never leave their first sphere, and the rule reports them all the same. On 723 files of
public React Three Fiber examples it reported 16 meshes: 5 whose instances move away from where
they start, 7 that stay inside a fixed volume, where the fix changes nothing you can see, and 4
that could go either way. That is why the rule is opt-in.

```tsx good filename=src/Dust.tsx
import type { InstancedMesh } from 'three';
import { useLayoutEffect, useRef } from 'react';

export function Dust({ trail }: { trail: Trail }) {
  const ref = useRef<InstancedMesh>(null!);
  useLayoutEffect(() => {
    trail.points.forEach((point, i) => ref.current.setMatrixAt(i, point.matrix));
    ref.current.instanceMatrix.needsUpdate = true;
  }, [trail]);
  return <instancedMesh ref={ref} args={[undefined, undefined, trail.points.length]} />;
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | `[]` | Files the rule skips, matched against the absolute path and the path relative to the working directory or workspace root. |
| `extraModules` | `string[]` | `[]` | More module specifiers that mark a file as three.js code (a project module that re-exports three.js, such as `@acme/engine`); subpaths match too, and their imports count as three.js classes and R3F hooks. |

```js
'noctcore-three/instanced-mesh-bounding-sphere': ['error', { allowIn: ['**/demos/**'] }]
```

## When not to use it

A scene whose instanced meshes only animate in place. Turn it on for a pass over a codebase with
moving instances (trails, swarms, scrolled content), fix or dismiss what it finds, and leave it
off if the remaining reports are meshes that stay put.

## Related

- [`instanced-mesh-needs-update`](../instanced-mesh-needs-update/): the other thing `setMatrixAt()`
  needs, the `instanceMatrix.needsUpdate` flag that three.js documents as required.
