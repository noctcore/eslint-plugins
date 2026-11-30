import { ruleTester } from '@noctcore/eslint-test-utils';

import { explicitShadowMapTypeRule } from '../../src/rules/explicit-shadow-map-type';
import { projectFile } from '../support/project';

const R182 = [{ threeVersion: 182, fiberVersion: 9 }] as const;
const R181 = [{ threeVersion: 181, fiberVersion: 9 }] as const;
const TSX = 'src/Scene.tsx';

const NAMED = "import { PCFSoftShadowMap } from 'three';\nrenderer.shadowMap.type = PCFSoftShadowMap;";
const NAMESPACE = "import * as THREE from 'three';\nrenderer.shadowMap.type = THREE.PCFSoftShadowMap;";
const CANVAS = "import { Canvas } from '@react-three/fiber';\nexport const App = () => <Canvas shadows><Scene /></Canvas>;";

const canvas = (attribute: string): string =>
  `import { Canvas } from '@react-three/fiber';\nexport const App = () => <Canvas ${attribute}><Scene /></Canvas>;`;

ruleTester.run('explicit-shadow-map-type', explicitShadowMapTypeRule, {
  valid: [
    // The fix: the type three.js keeps.
    { code: "import { PCFShadowMap } from 'three';\nrenderer.shadowMap.type = PCFShadowMap;", options: R182 },
    { code: "import * as THREE from 'three';\nrenderer.shadowMap.type = THREE.VSMShadowMap;", options: R182 },
    { code: canvas('shadows="percentage"'), filename: TSX, options: R182 },
    // Below r182 the soft type is its own filter.
    { code: NAMED, options: R181 },
    { code: NAMESPACE, options: R181 },
    { code: CANVAS, filename: TSX, options: R181 },
    { code: canvas('shadows="soft"'), filename: TSX, options: [{ threeVersion: 170, fiberVersion: 8 }] },
    // Canvas values that name another type, turn shadows off, or cannot be read.
    { code: canvas('shadows="basic"'), filename: TSX, options: R182 },
    { code: canvas('shadows="variance"'), filename: TSX, options: R182 },
    { code: canvas('shadows={false}'), filename: TSX, options: R182 },
    { code: canvas('shadows={quality.shadows}'), filename: TSX, options: R182 },
    { code: canvas('shadows={{ type: BasicShadowMap }}'), filename: TSX, options: R182 },
    { code: canvas('dpr={[1, 2]}'), filename: TSX, options: R182 },
    // React Three Fiber 10 maps the shorthand to PCFShadowMap.
    { code: CANVAS, filename: TSX, options: [{ threeVersion: 187, fiberVersion: 10 }] },
    { code: canvas('shadows="soft"'), filename: TSX, options: [{ threeVersion: 187, fiberVersion: 10 }] },
    // A `shadows` prop on something that is not R3F's Canvas.
    { code: "import * as THREE from 'three';\nimport { Canvas } from './Canvas';\nexport const App = () => <Canvas shadows />;", filename: TSX, options: R182 },
    { code: "import { Canvas } from '@react-three/fiber';\nexport const App = () => <Canvas><Stage shadows /></Canvas>;", filename: TSX, options: R182 },
    // A constant of the same name that is not three.js's.
    { code: "import * as THREE from 'three';\nimport { PCFSoftShadowMap } from './constants';\nuse(PCFSoftShadowMap);", options: R182 },
    { code: "import * as THREE from 'three';\nuse(Other.PCFSoftShadowMap, config.PCFSoftShadowMap);", options: R182 },
    { code: "import * as THREE from 'three';\nfunction f(THREE) { return THREE.PCFSoftShadowMap; }", options: R182 },
    // An import that is never used is another rule's to report.
    { code: "import { PCFSoftShadowMap, PCFShadowMap } from 'three';\nrenderer.shadowMap.type = PCFShadowMap;", options: R182 },
    // The declared range decides when the option is unset, and its lowest version counts.
    { code: NAMED, filename: projectFile({ dependencies: { three: '^0.181.0' } }) },
    { code: NAMED, filename: projectFile({ dependencies: { three: '>=0.170.0' }, installed: { three: '0.187.0' } }) },
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.181.0', '@react-three/fiber': '^9.8.0' } }),
    },
    // An unknown three.js version reports nothing.
    { code: NAMED, filename: projectFile({ dependencies: { react: '^19.0.0' } }) },
    { code: CANVAS, filename: projectFile({ dependencies: { '@react-three/fiber': '^9.8.0' } }) },
    // An unknown React Three Fiber version leaves the Canvas shapes alone.
    { code: CANVAS, filename: projectFile({ dependencies: { three: '^0.186.0' } }) },
    { code: CANVAS, filename: TSX, options: [{ threeVersion: 186 }] },
    // React Three Fiber 10, read from disk.
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.187.0', '@react-three/fiber': '^10.0.0-alpha.6' } }),
    },
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.187.0', '@react-three/fiber': 'next' }, installed: { '@react-three/fiber': '10.0.0-alpha.6' } }),
    },
    // WebGPURenderer kept its own soft filter until r186.
    { code: "import { PCFSoftShadowMap } from 'three/webgpu';\nrenderer.shadowMap.type = PCFSoftShadowMap;", options: [{ threeVersion: 185 }] },
    { code: "import * as THREE from 'three/webgpu';\nrenderer.shadowMap.type = THREE.PCFSoftShadowMap;", options: [{ threeVersion: 182 }] },
    // The constant from `three` in a file that renders through the WebGPU build.
    { code: "import { PCFSoftShadowMap } from 'three';\nimport { WebGPURenderer } from 'three/webgpu';\nrenderer.shadowMap.type = PCFSoftShadowMap;", options: [{ threeVersion: 185 }] },
    { code: "import { PCFSoftShadowMap } from 'three';\nimport { color } from 'three/tsl';\nrenderer.shadowMap.type = PCFSoftShadowMap;", options: [{ threeVersion: 185 }] },
    { code: "import { Canvas } from '@react-three/fiber';\nimport { WebGPURenderer } from 'three/webgpu';\nexport const App = () => <Canvas shadows />;", filename: TSX, options: [{ threeVersion: 185, fiberVersion: 9 }] },
    // A re-export may be either build, so it waits for r186 too.
    { code: "import { PCFSoftShadowMap } from '@acme/engine';\nrenderer.shadowMap.type = PCFSoftShadowMap;", options: [{ threeVersion: 185, extraModules: ['@acme/engine'] }] },
    // A fiber range that can reach 10 does not prove the project is below it.
    { code: CANVAS, filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '>=9' } }) },
    { code: CANVAS, filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '*' } }) },
    { code: CANVAS, filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '^9 || ^10' } }) },
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '>=9' }, installed: { '@react-three/fiber': '10.0.0-alpha.6' } }),
    },
    // Exempt file.
    { code: NAMED, filename: '/repo/src/legacy/renderer.ts', options: [{ threeVersion: 186, allowIn: ['**/legacy/**'] }] },
  ],
  invalid: [
    { code: NAMED, options: R182, errors: [{ messageId: 'deprecatedType', data: { revision: '182' } }] },
    { code: NAMESPACE, options: [{ threeVersion: 186 }], errors: [{ messageId: 'deprecatedType', data: { revision: '186' } }] },
    {
      // Every use is reported, a renamed import included.
      code: "import { PCFSoftShadowMap as Soft, WebGLRenderer } from 'three';\nconst types = [Soft];\nfunction setup(renderer: WebGLRenderer) { renderer.shadowMap.type = Soft; }",
      options: R182,
      errors: [{ messageId: 'deprecatedType' }, { messageId: 'deprecatedType' }],
    },
    {
      // In the object form of Canvas shadows.
      code: "import * as THREE from 'three';\nimport { Canvas } from '@react-three/fiber';\nexport const App = () => <Canvas shadows={{ type: THREE.PCFSoftShadowMap }} />;",
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'deprecatedType' }],
    },
    {
      // A project module that re-exports three.js: from r186, the release that covers both builds.
      code: "import { PCFSoftShadowMap } from '@acme/engine';\nrenderer.shadowMap.type = PCFSoftShadowMap;",
      options: [{ threeVersion: 186, extraModules: ['@acme/engine'] }],
      errors: [{ messageId: 'removedType', data: { revision: '186' } }],
    },
    {
      // The WebGPU build from r186.
      code: "import { PCFSoftShadowMap } from 'three/webgpu';\nrenderer.shadowMap.type = PCFSoftShadowMap;",
      options: [{ threeVersion: 186 }],
      errors: [{ messageId: 'removedType', data: { revision: '186' } }],
    },
    {
      code: "import * as THREE from 'three/webgpu';\nrenderer.shadowMap.type = THREE.PCFSoftShadowMap;",
      options: [{ threeVersion: 187 }],
      errors: [{ messageId: 'removedType', data: { revision: '187' } }],
    },
    {
      code: "import { PCFSoftShadowMap } from 'three';\nimport { color } from 'three/tsl';\nrenderer.shadowMap.type = PCFSoftShadowMap;",
      options: [{ threeVersion: 186 }],
      errors: [{ messageId: 'removedType' }],
    },
    {
      code: "import { Canvas } from '@react-three/fiber';\nimport { WebGPURenderer } from 'three/webgpu';\nexport const App = () => <Canvas shadows />;",
      filename: TSX,
      options: [{ threeVersion: 186, fiberVersion: 9 }],
      errors: [{ messageId: 'canvasShadows' }],
    },
    {
      // One step away: an add-on import is not the WebGPU build.
      code: "import { PCFSoftShadowMap } from 'three';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nrenderer.shadowMap.type = PCFSoftShadowMap;",
      options: [{ threeVersion: 182 }],
      errors: [{ messageId: 'deprecatedType', data: { revision: '182' } }],
    },
    {
      // An open fiber range falls to the installed copy.
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '>=9' }, installed: { '@react-three/fiber': '9.8.2' } }),
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', revision: '186' } }],
    },
    {
      // A range bounded below 10 decides by itself.
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '>=8 <10' } }),
      errors: [{ messageId: 'canvasShadows' }],
    },
    {
      code: CANVAS,
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', revision: '182' } }],
    },
    {
      code: canvas('shadows={true}'),
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows={true}', revision: '182' } }],
    },
    {
      code: canvas('shadows="soft"'),
      filename: TSX,
      options: [{ threeVersion: 187, fiberVersion: 8 }],
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows="soft"', revision: '187' } }],
    },
    { code: canvas("shadows={'soft'}"), filename: TSX, options: R182, errors: [{ messageId: 'canvasShadows' }] },
    { code: canvas('shadows={`soft`}'), filename: TSX, options: R182, errors: [{ messageId: 'canvasShadows' }] },
    {
      // A renamed Canvas import.
      code: "import { Canvas as Stage } from '@react-three/fiber';\nexport const App = () => <Stage shadows />;",
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'canvasShadows' }],
    },
    // Both versions read from the nearest package.json.
    {
      code: NAMED,
      filename: projectFile({ dependencies: { three: '^0.182.0' } }),
      errors: [{ messageId: 'deprecatedType', data: { revision: '182' } }],
    },
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.186.0', '@react-three/fiber': '^9.8.2' } }),
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', revision: '186' } }],
    },
    // The installed copies, when the ranges are not version ranges.
    {
      code: CANVAS,
      filename: projectFile({
        dependencies: { three: 'catalog:', '@react-three/fiber': 'catalog:' },
        installed: { three: '0.183.0', '@react-three/fiber': '9.8.2' },
      }),
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', revision: '183' } }],
    },
    // The options win over the disk.
    {
      code: CANVAS,
      filename: projectFile({ dependencies: { three: '^0.170.0', '@react-three/fiber': '^10.0.0-alpha.6' } }),
      options: R182,
      errors: [{ messageId: 'canvasShadows' }],
    },
  ],
});

ruleTester.run('explicit-shadow-map-type outside three.js files', explicitShadowMapTypeRule, {
  valid: [{ code: 'renderer.shadowMap.type = PCFSoftShadowMap;', options: [{ threeVersion: 186 }] }],
  invalid: [],
});
