/**
 * Every plugin's `meta.version` must be its package's real version.
 *
 * ESLint reads `meta.version` to identify a plugin, so a stale one misreports
 * which build is loaded. All nine plugins had drifted at once, by as much as
 * three minors, because the number lived in a literal in `src/index.ts` and in
 * package.json, and changesets only ever updated the second.
 *
 * `scripts/sync-plugin-versions.ts` keeps them equal. This test is what notices
 * if that script stops running, which is the failure the drift itself could not
 * announce.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PLUGINS } from './plugins';

interface MetaPlugin {
  readonly meta?: { readonly name?: string; readonly version?: string };
}

const packagesDir = fileURLToPath(new URL('../../', import.meta.url));

function manifest(name: string): { name: string; version: string } {
  return JSON.parse(
    readFileSync(`${packagesDir}eslint-plugin-${name}/package.json`, 'utf8'),
  ) as { name: string; version: string };
}

it('covers every eslint-plugin package', () => {
  const packages = readdirSync(packagesDir)
    .filter((dir) => dir.startsWith('eslint-plugin-'))
    .map((dir) => dir.slice('eslint-plugin-'.length))
    .sort();
  expect(Object.keys(PLUGINS).sort()).toEqual(packages);
});

describe.each(Object.entries<MetaPlugin>(PLUGINS))('@noctcore/eslint-plugin-%s', (name, plugin) => {
  it('reports its real version and name in meta', () => {
    const pkg = manifest(name);
    expect(plugin.meta?.version).toBe(pkg.version);
    expect(plugin.meta?.name).toBe(pkg.name);
  });
});
