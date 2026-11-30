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
      // A project module that re-exports three.js.
      code: "import { PCFSoftShadowMap } from '@acme/engine';\nrenderer.shadowMap.type = PCFSoftShadowMap;",
      options: [{ threeVersion: 182, extraModules: ['@acme/engine'] }],
      errors: [{ messageId: 'deprecatedType' }],
    },
    {
      code: CANVAS,
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', fiber: '9', revision: '182' } }],
    },
    {
      code: canvas('shadows={true}'),
      filename: TSX,
      options: R182,
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows={true}', fiber: '9', revision: '182' } }],
    },
    {
      code: canvas('shadows="soft"'),
      filename: TSX,
      options: [{ threeVersion: 187, fiberVersion: 8 }],
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows="soft"', fiber: '8', revision: '187' } }],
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
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', fiber: '9', revision: '186' } }],
    },
    // The installed copies, when the ranges are not version ranges.
    {
      code: CANVAS,
      filename: projectFile({
        dependencies: { three: 'catalog:', '@react-three/fiber': 'catalog:' },
        installed: { three: '0.183.0', '@react-three/fiber': '9.8.2' },
      }),
      errors: [{ messageId: 'canvasShadows', data: { written: 'shadows', fiber: '9', revision: '183' } }],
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
