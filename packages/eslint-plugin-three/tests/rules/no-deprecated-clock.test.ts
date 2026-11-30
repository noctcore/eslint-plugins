import { ruleTester } from '@noctcore/eslint-test-utils';

import { noDeprecatedClockRule } from '../../src/rules/no-deprecated-clock';
import { projectFile } from '../support/project';

const R183 = [{ threeVersion: 183 }] as const;
const R182 = [{ threeVersion: 182 }] as const;

const NAMED = "import { Clock } from 'three';\nconst clock = new Clock();";
const NAMESPACE = "import * as THREE from 'three';\nconst clock = new THREE.Clock();";

ruleTester.run('no-deprecated-clock', noDeprecatedClockRule, {
  valid: [
    // The fix: Timer.
    {
      code: "import { Timer } from 'three';\nconst timer = new Timer();\nfunction animate(time) { timer.update(time); mixer.update(timer.getDelta()); }",
      options: R183,
    },
    // Below r183 Clock is not deprecated.
    { code: NAMED, options: R182 },
    { code: NAMESPACE, options: [{ threeVersion: 170 }] },
    // The clock React Three Fiber builds is the library's to replace.
    {
      code: "import { useFrame, useThree } from '@react-three/fiber';\nfunction Spin() { const clock = useThree((s) => s.clock); useFrame((state) => { ref.current.rotation.y = state.clock.elapsedTime + clock.getDelta(); }); return null; }",
      options: R183,
    },
    // A Clock that is not three.js's.
    { code: "import * as THREE from 'three';\nimport { Clock } from './clock';\nconst clock = new Clock();", options: R183 },
    { code: "import * as THREE from 'three';\nclass Clock {}\nconst clock = new Clock();", options: R183 },
    { code: "import * as THREE from 'three';\nconst clock = new Other.Clock();", options: R183 },
    // A local class that shadows the import where it is constructed.
    { code: "import { Clock } from 'three';\nfunction f() { class Clock {} return new Clock(); }", options: R183 },
    { code: "import * as THREE from 'three';\nfunction f(THREE) { return new THREE.Clock(); }", options: R183 },
    // A type-only use constructs nothing.
    { code: "import type { Clock } from 'three';\nimport { Scene } from 'three';\nfunction tick(clock: Clock) { return clock.getDelta(); }", options: R183 },
    // The declared range decides when the option is unset, and its lowest version counts.
    { code: NAMED, filename: projectFile({ dependencies: { three: '^0.182.0' } }) },
    { code: NAMED, filename: projectFile({ dependencies: { three: '>=0.170.0' }, installed: { three: '0.187.0' } }) },
    { code: NAMED, filename: projectFile({ peerDependencies: { three: '^0.160.0 || ^0.183.0' } }) },
    // An unknown version reports nothing.
    { code: NAMED, filename: projectFile({ dependencies: { react: '^19.0.0' } }) },
    { code: NAMED, filename: projectFile({ dependencies: { three: 'latest' } }) },
    // The option wins over the disk.
    { code: NAMED, filename: projectFile({ dependencies: { three: '^0.187.0' } }), options: R182 },
    // Exempt file.
    { code: NAMED, filename: '/repo/src/legacy/loop.ts', options: [{ threeVersion: 183, allowIn: ['**/legacy/**'] }] },
  ],
  invalid: [
    { code: NAMED, options: R183, errors: [{ messageId: 'deprecatedClock', data: { revision: '183' } }] },
    { code: NAMESPACE, options: [{ threeVersion: 187 }], errors: [{ messageId: 'deprecatedClock', data: { revision: '187' } }] },
    {
      // A local class that shadows the import somewhere else does not hide the import here.
      code: "import { Clock } from 'three';\nfunction f() { class Clock {} return new Clock(); }\nconst clock = new Clock();",
      options: R183,
      errors: [{ messageId: 'deprecatedClock', line: 3 }],
    },
    {
      // A renamed import, and the WebGPU entry point.
      code: "import { Clock as ThreeClock } from 'three/webgpu';\nfunction start() { return new ThreeClock(false); }",
      options: R183,
      errors: [{ messageId: 'deprecatedClock' }],
    },
    {
      // A project module that re-exports three.js.
      code: "import { Clock } from '@acme/engine';\nconst clock = new Clock();",
      options: [{ threeVersion: 183, extraModules: ['@acme/engine'] }],
      errors: [{ messageId: 'deprecatedClock' }],
    },
    {
      // In a component beside the library's own clock: only the constructed one.
      code: "import * as THREE from 'three';\nimport { useFrame } from '@react-three/fiber';\nfunction Spin() { const clock = useMemo(() => new THREE.Clock(), []); useFrame((state) => { use(state.clock.elapsedTime, clock.getDelta()); }); return null; }",
      options: R183,
      errors: [{ messageId: 'deprecatedClock' }],
    },
    // The declared range, read from the nearest package.json.
    {
      code: NAMED,
      filename: projectFile({ dependencies: { three: '^0.183.0' } }),
      errors: [{ messageId: 'deprecatedClock', data: { revision: '183' } }],
    },
    {
      code: NAMED,
      filename: projectFile({ dependencies: { three: '~0.186.1' }, installed: { three: '0.170.0' } }),
      errors: [{ messageId: 'deprecatedClock', data: { revision: '186' } }],
    },
    // The installed copy, when the range is not a version range or nothing declares three.
    {
      code: NAMED,
      filename: projectFile({ dependencies: { three: 'catalog:' }, installed: { three: '0.184.0' } }),
      errors: [{ messageId: 'deprecatedClock', data: { revision: '184' } }],
    },
    {
      code: NAMED,
      filename: projectFile({ installed: { three: '0.183.1' } }),
      errors: [{ messageId: 'deprecatedClock', data: { revision: '183' } }],
    },
    // The option wins over the disk.
    {
      code: NAMED,
      filename: projectFile({ dependencies: { three: '^0.170.0' } }),
      options: R183,
      errors: [{ messageId: 'deprecatedClock', data: { revision: '183' } }],
    },
  ],
});

ruleTester.run('no-deprecated-clock outside three.js files', noDeprecatedClockRule, {
  valid: [{ code: '// a Clock from another library\nconst clock = new Clock();', options: R183 }],
  invalid: [],
});
