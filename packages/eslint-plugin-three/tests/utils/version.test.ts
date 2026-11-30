import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { projectBelowMajor, projectVersion, rangeBelowMajor, rangeFloor } from '../../src/utils/version';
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

describe('rangeBelowMajor', () => {
  it.each(['^9.8.2', '~9.8', '9.8.2', '9.x', '9', '=9.0.0', '<10', '<10.0.0', '<=9.99.0', '>=8 <10', '>=8.0.0 <10.0.0-0',
    '^8 || ^9', '8.0.0 - 9.9.9', '^0.5.0', 'npm:@react-three/fiber@^9.0.0'])('%j stays below 10', (range) => {
    expect(rangeBelowMajor(range, 10)).toBe(true);
  });

  it.each(['>=9', '>9.0.0', '*', '', 'x', '^10.0.0-alpha.6', '10', '^9 || ^10', '^9 || >=9', '<=10', '<10.1', '<11',
    '>=8 <=10.0.0', '9.0.0 - 10.0.0', '^9 || *'])('%j can reach 10 or more', (range) => {
    expect(rangeBelowMajor(range, 10)).toBe(false);
  });

  it.each(['latest', 'catalog:', 'workspace:*', '^9 || next'])('gives null for %j, which is not a version range', (range) => {
    expect(rangeBelowMajor(range, 10)).toBeNull();
  });
});

describe('projectBelowMajor', () => {
  const FIBER = '@react-three/fiber';
  const below = (shape: Parameters<typeof projectDir>[0]): boolean => {
    const dir = projectDir(shape);
    return projectBelowMajor(path.join(dir, 'src', 'scene.tsx'), dir, FIBER, 10);
  };

  it('is true when the whole declared range is below the major', () => {
    expect(below({ dependencies: { [FIBER]: '^9.8.2' } })).toBe(true);
  });

  it('is true for a bounded range whatever is installed', () => {
    expect(below({ dependencies: { [FIBER]: '^9.8.2' }, installed: { [FIBER]: '10.0.0' } })).toBe(true);
  });

  it('asks the installed copy when the range is open upwards', () => {
    expect(below({ dependencies: { [FIBER]: '>=9' }, installed: { [FIBER]: '9.8.2' } })).toBe(true);
    expect(below({ dependencies: { [FIBER]: '>=9' }, installed: { [FIBER]: '10.0.0-alpha.6' } })).toBe(false);
    expect(below({ dependencies: { [FIBER]: '*' }, installed: { [FIBER]: '10.1.0' } })).toBe(false);
  });

  it('is false for an open range with nothing installed', () => {
    expect(below({ dependencies: { [FIBER]: '>=9' } })).toBe(false);
    expect(below({ dependencies: { [FIBER]: '*' } })).toBe(false);
  });

  it('needs every declared range below the major', () => {
    expect(below({ dependencies: { [FIBER]: '^9.8.2' }, peerDependencies: { [FIBER]: '>=8' } })).toBe(false);
    expect(below({ dependencies: { [FIBER]: '^9.8.2' }, peerDependencies: { [FIBER]: '^8 || ^9' } })).toBe(true);
  });

  it('asks the installed copy when the range is not a version range', () => {
    expect(below({ dependencies: { [FIBER]: 'catalog:' }, installed: { [FIBER]: '9.8.2' } })).toBe(true);
    expect(below({ dependencies: { [FIBER]: 'catalog:' } })).toBe(false);
  });

  it('is false when the package is neither declared nor installed', () => {
    expect(below({ dependencies: { react: '^19.0.0' } })).toBe(false);
  });

  it('is false for a range at or above the major', () => {
    expect(below({ dependencies: { [FIBER]: '^10.0.0-alpha.6' } })).toBe(false);
  });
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

  describe('without a workspace root', () => {
    // outer/ declares and installs three; outer/app/ is a project of its own with no lockfile.
    const outer = projectDir({ dependencies: { three: '^0.187.0' }, installed: { three: '0.187.0' }, lockfile: false });
    const app = path.join(outer, 'app');
    mkdirSync(path.join(app, 'src', 'scene'), { recursive: true });
    writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0' } }));

    it('stops at the first directory that has a package.json', () => {
      expect(projectVersion(path.join(app, 'src', 'scene', 'sky.ts'), app, 'three')).toBeNull();
      expect(projectBelowMajor(path.join(app, 'src', 'scene', 'sky.ts'), app, 'three', 1)).toBe(false);
    });

    it('reads that directory itself, its manifest and its node_modules', () => {
      expect(projectVersion(path.join(outer, 'src', 'scene.ts'), outer, 'three')).toEqual({ major: 0, minor: 187 });
      const bare = projectDir({ installed: { three: '0.183.0' }, lockfile: false });
      expect(projectVersion(path.join(bare, 'src', 'scene.ts'), bare, 'three')).toEqual({ major: 0, minor: 183 });
    });

    it('reads nothing when no package.json sits above the file either', () => {
      const bare = projectDir({ installed: { three: '0.187.0', '@react-three/fiber': '9.8.2' }, lockfile: false, manifest: false });
      expect(projectVersion(path.join(bare, 'src', 'scene.ts'), bare, 'three')).toBeNull();
      expect(projectBelowMajor(path.join(bare, 'src', 'scene.ts'), bare, '@react-three/fiber', 10)).toBe(false);
    });

    it('stops at a package.json that is not valid JSON too', () => {
      const broken = path.join(outer, 'broken');
      mkdirSync(path.join(broken, 'src'), { recursive: true });
      writeFileSync(path.join(broken, 'package.json'), '{ "dependencies": ');
      expect(projectVersion(path.join(broken, 'src', 'scene.ts'), broken, 'three')).toBeNull();
    });
  });
});
