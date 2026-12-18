import { describe, expect, test } from 'bun:test';

import { createSpawnCmdShimSafeRule } from '../../src/typescript';
import { createFixture, messages, runSync } from '../test-utils/diskFixture';

/** A fixture with `tsx` installed at the root and `vitest` in a workspace, as a pnpm repo has. */
function repo(files: Record<string, string>) {
  return createFixture({
    'node_modules/.bin/tsx': '#!/bin/sh\n',
    'node_modules/.bin/tsx.cmd': '@echo off\n',
    'apps/web/node_modules/.bin/vitest': '#!/bin/sh\n',
    ...files,
  });
}

const run = (files: Record<string, string>, options = {}) =>
  runSync(createSpawnCmdShimSafeRule(options), repo(files).context());

describe('spawn-cmd-shim-safe', () => {
  test('reports a package manager spawned by name, with the program and line', () => {
    const violations = run({
      'scripts/dev.mjs': [
        "import { spawn } from 'node:child_process';",
        "const vite = spawn('pnpm', ['--filter', '@repo/web', 'dev'], { stdio: 'inherit' });",
        "const env = spawn('npx', ['cross-env', 'NODE_ENV=development', 'electron', '.']);",
      ].join('\n'),
    });
    expect(violations.map((v) => /spawns `([^`]+)`/u.exec(v.message)?.[1])).toEqual(['pnpm', 'npx']);
    expect(violations[0]).toMatchObject({ rule: 'spawn-cmd-shim-safe', file: 'scripts/dev.mjs', line: 2 });
    expect(violations[0]?.message).toMatch(/^line 2 spawns `pnpm`/u);
  });

  test('covers every spawn function, npm, tsx and turbo, and any installed CLI', () => {
    const violations = run({
      'a.ts': "spawnSync('npm', ['x']);\nexecFile('turbo', ['run', 'build']);\nexecFileSync('tsx', ['a.ts']);",
      'b.ts': "spawn('vitest', ['run']);",
    });
    expect(violations).toHaveLength(4);
  });

  test('reports a node_modules/.bin path, written out or built with join', () => {
    const violations = run({
      'a.ts': "spawnSync('node_modules/.bin/tsc', []);",
      'b.ts': "const TSC = join(root, 'node_modules', '.bin', 'tsc');\nspawnSync(TSC, ['-b']);",
    });
    expect(violations).toHaveLength(2);
    expect(violations[1]?.message).toContain('(const TSC)');
  });

  test('follows a local wrapper to the call that hands it a shim', () => {
    const violations = run({
      'a.ts': "function sh(cmd, args) { return spawnSync(cmd, args); }\nsh('pnpm', ['i']);\nsh('git', ['status']);",
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('sh() -> spawnSync');
    expect(violations[0]?.message).toMatch(/^line 2/u);
  });

  test('passes a configured helper, process.execPath, a real executable and an explicit shell', () => {
    expect(
      run(
        {
          'a.ts': "const plan = spawnPlan('pnpm', ['x']);\nspawnSync(plan.command, [...plan.args]);\nspawn(spawnPlan('npm', []).command, []);",
          'b.ts': "spawnSync('git', ['status']);\nspawn(process.execPath, ['cli.js']);",
          'c.mjs': "spawnSync('pnpm', ['--filter', '@repo/db', 'seed'], { shell: process.platform === 'win32' });",
        },
        { helpers: ['spawnPlan'] },
      ),
    ).toEqual([]);
  });

  test('reports a dynamic argument under a shell, which cmd.exe would re-parse', () => {
    const violations = run({
      'a.mjs': "spawnSync('pnpm', ['--filter', process.argv[2], 'build'], { shell: true });",
    });
    expect(violations).toHaveLength(1);
  });

  test('reports a shell that is literally false', () => {
    expect(run({ 'a.ts': "spawnSync('pnpm', ['i'], { shell: false });" })).toHaveLength(1);
  });

  test('leaves a program chosen by a condition alone', () => {
    expect(
      run({ 'a.mjs': "const [cmd, args] = win32 ? ['cmd.exe', ['/c', 'pnpm']] : ['pnpm', []];\nspawn(cmd, args);" }),
    ).toEqual([]);
  });

  test('skips an allowed file and generated output, and reads only the source globs', () => {
    const files = {
      'tools/launch.ts': "spawn('pnpm', []);",
      'src/gen/client.gen.ts': "spawn('pnpm', []);",
      'docs/example.md': "spawn('pnpm', [])",
    };
    expect(run(files, { allowedFiles: ['tools/**'] })).toEqual([]);
    expect(run(files).map((v) => v.file)).toEqual(['tools/launch.ts']);
  });

  test('commands replaces the default names, and installedBins: false ignores node_modules', () => {
    const files = { 'a.ts': "spawn('pnpm', []);\nspawn('bun', []);\nspawn('vitest', []);" };
    expect(messages(run(files, { commands: ['bun'], installedBins: false }))).toEqual([
      expect.stringContaining('spawns `bun`'),
    ]);
    expect(run(files, { installedBins: false })).toHaveLength(1);
  });

  test('works with no node_modules installed', () => {
    const fixture = createFixture({ 'a.ts': "spawn('pnpm', []);" });
    expect(runSync(createSpawnCmdShimSafeRule(), fixture.context())).toHaveLength(1);
  });

  test('names the configured helper in the message', () => {
    const [violation] = run({ 'a.ts': "spawn('pnpm', []);" }, { helpers: ['spawnPlan'] });
    expect(violation?.message).toContain('spawnPlan()');
  });
});
