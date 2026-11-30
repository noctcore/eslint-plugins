import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { projectVersion, rangeFloor } from '../../src/utils/version';
import { projectDir } from '../support/project';

describe('rangeFloor', () => {
  it.each([
    ['0.186.0', { major: 0, minor: 186 }],
    ['^0.186.0', { major: 0, minor: 186 }],
    ['~0.186.2', { major: 0, minor: 186 }],
    ['>=0.186.0', { major: 0, minor: 186 }],
    ['>= 0.186.0 < 0.190.0', { major: 0, minor: 186 }],
    ['<0.190.0 >=0.183', { major: 0, minor: 183 }],
    ['0.186.x', { major: 0, minor: 186 }],
    ['0.186', { major: 0, minor: 186 }],
    ['=v0.186.1', { major: 0, minor: 186 }],
    ['0.170.0 - 0.186.0', { major: 0, minor: 170 }],
    ['^0.160.0 || ^0.186.0', { major: 0, minor: 160 }],
    ['^0.186.0 || >=0.150.0', { major: 0, minor: 150 }],
    ['npm:three@^0.186.0', { major: 0, minor: 186 }],
    ['npm:@acme/three@~0.183.1', { major: 0, minor: 183 }],
    ['^9.8.2', { major: 9, minor: 8 }],
    ['10.0.0-alpha.6', { major: 10, minor: 0 }],
    ['^10.0.0-alpha.6', { major: 10, minor: 0 }],
    // No lower bound: any version, the oldest included.
    ['*', { major: 0, minor: 0 }],
    ['', { major: 0, minor: 0 }],
    ['x', { major: 0, minor: 0 }],
    ['<0.190.0', { major: 0, minor: 0 }],
    ['^0.186.0 || *', { major: 0, minor: 0 }],
  ])('reads %j', (range, floor) => {
    expect(rangeFloor(range)).toEqual(floor);
  });

  it.each(['latest', 'next', 'workspace:*', 'workspace:^', 'catalog:', 'catalog:three', 'file:../three',
    'github:mrdoob/three.js#dev', 'https://example.com/three.tgz', '^0.186.0 || latest'])(
    'gives null for %j, which is not a version range',
    (range) => {
      expect(rangeFloor(range)).toBeNull();
    },
  );
});

describe('projectVersion', () => {
  const file = (dir: string, ...parts: string[]): string => path.join(dir, ...parts);

  it('reads the declared range of the nearest package.json', () => {
    const dir = projectDir({ dependencies: { three: '^0.186.0' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toEqual({ major: 0, minor: 186 });
  });

  it('prefers the declared range over a newer installed copy', () => {
    const dir = projectDir({ dependencies: { three: '>=0.170.0' }, installed: { three: '0.187.0' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toEqual({ major: 0, minor: 170 });
  });

  it('takes the lowest of a dev range and a peer range', () => {
    const dir = projectDir({ dependencies: { three: '^0.187.0' }, peerDependencies: { three: '>=0.160.0' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toEqual({ major: 0, minor: 160 });
  });

  it('falls back to the installed copy when the range is not a version range', () => {
    const dir = projectDir({ dependencies: { three: 'catalog:' }, installed: { three: '0.183.2' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toEqual({ major: 0, minor: 183 });
  });

  it('falls back to the installed copy when no manifest declares the package', () => {
    const dir = projectDir({ installed: { '@react-three/fiber': '10.0.0-alpha.6' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, '@react-three/fiber')).toEqual({ major: 10, minor: 0 });
  });

  it('gives null when the package is neither declared nor installed', () => {
    const dir = projectDir({ dependencies: { react: '^19.0.0' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toBeNull();
  });

  it('gives null when the range cannot be read and nothing is installed', () => {
    const dir = projectDir({ dependencies: { three: 'latest' } });
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toBeNull();
  });

  it('lets a workspace package decide over the workspace root', () => {
    const dir = projectDir({ dependencies: { three: '^0.170.0' } });
    const app = path.join(dir, 'apps', 'web');
    mkdirSync(path.join(app, 'src'), { recursive: true });
    writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { three: '^0.186.0' } }));
    expect(projectVersion(file(app, 'src', 'scene.ts'), app, 'three')).toEqual({ major: 0, minor: 186 });
    expect(projectVersion(file(dir, 'scripts', 'bake.ts'), dir, 'three')).toEqual({ major: 0, minor: 170 });
  });

  it('walks past a package.json that does not declare the package', () => {
    const dir = projectDir({ dependencies: { three: '^0.183.0' } });
    const app = path.join(dir, 'apps', 'web');
    mkdirSync(path.join(app, 'src'), { recursive: true });
    writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0' } }));
    expect(projectVersion(file(app, 'src', 'scene.ts'), app, 'three')).toEqual({ major: 0, minor: 183 });
  });

  it('resolves a relative file name against the working directory', () => {
    const dir = projectDir({ dependencies: { three: '^0.186.0' } });
    expect(projectVersion('src/scene.ts', dir, 'three')).toEqual({ major: 0, minor: 186 });
  });

  it('reads nothing from a package.json that is not valid JSON', () => {
    const dir = projectDir({});
    writeFileSync(path.join(dir, 'package.json'), '{ "dependencies": { "three": ');
    expect(projectVersion(file(dir, 'src', 'scene.ts'), dir, 'three')).toBeNull();
  });
});
