import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll } from 'vitest';

export interface ProjectShape {
  /** `dependencies` of the project's `package.json`. */
  readonly dependencies?: Record<string, string>;
  /** `peerDependencies` of the project's `package.json`. */
  readonly peerDependencies?: Record<string, string>;
  /** Package name to version, written as `node_modules/<name>/package.json`. */
  readonly installed?: Record<string, string>;
  /** False leaves out the `bun.lock` that marks the project as a workspace root. */
  readonly lockfile?: boolean;
  /** False leaves out the project's own `package.json`. */
  readonly manifest?: boolean;
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/**
 * A throwaway project on disk for the rules that read the three.js version
 * from the manifest or from `node_modules`. A `bun.lock` marks it as the
 * workspace root (unless `lockfile` is false), so the lookup never leaves it.
 * Returns the project directory; it is removed after the suite.
 */
export function projectDir(shape: ProjectShape): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'three-version-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  if (shape.lockfile !== false) writeFileSync(path.join(dir, 'bun.lock'), '{}');
  if (shape.manifest !== false) {
    writeJson(path.join(dir, 'package.json'), {
      name: 'app',
      dependencies: shape.dependencies,
      peerDependencies: shape.peerDependencies,
    });
  }
  for (const [name, version] of Object.entries(shape.installed ?? {})) {
    writeJson(path.join(dir, 'node_modules', ...name.split('/'), 'package.json'), { name, version });
  }
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  return dir;
}

/** The path of a source file inside a throwaway project (see `projectDir`). */
export function projectFile(shape: ProjectShape, name = 'scene.tsx'): string {
  return path.join(projectDir(shape), 'src', name);
}
