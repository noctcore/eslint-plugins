import { describe, expect, test } from 'bun:test';

import { createSpawnCmdShimSafeRule } from '../../src/typescript';
import { createFixture, messages, runSync } from '../test-utils/diskFixture';

/** Put on the first line (no newline, so line numbers hold) of each file: the rule reads only `child_process`. */
const CP = "import { spawn, spawnSync, execFile, execFileSync } from 'node:child_process'; ";
const withCp = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [name, /\.(?:[cm]?[jt]s)$/u.test(name) ? CP + text : text]));

/** A fixture with `tsx` installed at the root and `vitest` in a workspace, as a pnpm repo has. */
function repo(files: Record<string, string>) {
  return createFixture({
    'node_modules/.bin/tsx': '#!/bin/sh\n',
    'node_modules/.bin/tsx.cmd': '@echo off\n',
    'apps/web/node_modules/.bin/vitest': '#!/bin/sh\n',
    ...withCp(files),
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
    const fixture = createFixture(withCp({ 'a.ts': "spawn('pnpm', []);" }));
    expect(runSync(createSpawnCmdShimSafeRule(), fixture.context())).toHaveLength(1);
  });

  test('names the configured helper in the message', () => {
    const [violation] = run({ 'a.ts': "spawn('pnpm', []);" }, { helpers: ['spawnPlan'] });
    expect(violation?.message).toContain('spawnPlan()');
  });

  describe('only child_process spawns count', () => {
    const only = (text: string, name = 'a.ts', options = {}) => run({ [name]: text }, options).filter(() => true);
    const bare = (files: Record<string, string>) => runSync(createSpawnCmdShimSafeRule(), createFixture(files).context());

    test('reports a renamed import, a namespace import, a require and a destructured require', () => {
      const violations = bare({
        'a.ts': "import { spawn as launch } from 'child_process';\nlaunch('pnpm', []);",
        'b.ts': "import * as cp from 'node:child_process';\ncp.spawnSync('pnpm', []);",
        'c.cjs': "const cp = require('node:child_process');\ncp.execFile('pnpm', []);",
        'd.cjs': "const { spawn } = require('child_process');\nspawn('pnpm', []);",
        'e.cjs': "require('child_process').spawn('pnpm', []);",
        'f.ts': "import cp from 'node:child_process';\ncp.spawn('pnpm', []);",
      });
      expect(violations.map((v) => v.file)).toEqual(['a.ts', 'b.ts', 'c.cjs', 'd.cjs', 'e.cjs', 'f.ts']);
    });

    test('leaves cross-spawn, nano-spawn, execa, pty and any other spawn alone', () => {
      expect(
        bare({
          'a.ts': "import spawn from 'cross-spawn';\nspawn('pnpm', ['i']);\nspawn.sync('pnpm', ['i']);",
          'g.cjs': "const spawn = require('cross-spawn');\nconst result = spawn.sync('npm', ['list', '-g', '-depth', '0'], { stdio: 'inherit' });",
          'b.ts': "import spawn from 'nano-spawn';\nawait spawn('pnpm', ['i']);",
          'c.ts': "import { execa } from 'execa';\nawait execa('pnpm', ['i']);\nchild_process_note();",
          'd.ts': "import * as pty from 'node-pty';\npty.spawn('pnpm', [], {});",
          'e.ts': "child.spawn('pnpm', []);\nBun.spawn(['pnpm']);",
          'f.ts': "import { spawn } from 'node:child_process';\nconst cross = require('cross-spawn');\ncross.spawn('pnpm', []);",
        }),
      ).toEqual([]);
    });

    test('a file that never names child_process is not parsed', () => {
      expect(only("spawn('pnpm', [])", 'x.ts').length).toBe(1);
      expect(bare({ 'x.ts': "spawn('pnpm', []);" })).toEqual([]);
    });
  });

  test('skips build, out and minified output by default', () => {
    expect(
      run({
        'build/a.js': "spawn('pnpm', []);",
        'out/b.js': "spawn('pnpm', []);",
        'public/c.min.js': "spawn('pnpm', []);",
        'src/d.ts': "spawn('pnpm', []);",
      }).map((v) => v.file),
    ).toEqual(['src/d.ts']);
  });

  describe('a shell option', () => {
    test('leaves a shell with no argument list, and a same-scope options const, alone', () => {
      expect(
        run({
          'a.ts': "spawn('pnpm', { shell: true });",
          'b.ts': "spawn('pnpm install', { shell: true });",
          'c.ts': "const opts = { shell: true };\nspawn('pnpm', ['i'], opts);",
          'd.ts': "const opts = { shell: true };\nspawn('pnpm', opts);",
        }),
      ).toEqual([]);
    });

    test('reports a dynamic argument under a shell with its own message', () => {
      const [violation] = run({ 'a.ts': "const opts = { shell: true };\nspawn('pnpm', [process.argv[2]], opts);" });
      expect(violation?.message).toContain('under a `shell` option');
    });

    test('a wrapper that passes the shell itself: constant arguments pass, dynamic ones report', () => {
      expect(
        run({ 'a.ts': "function run(cmd, args) { return spawn(cmd, args, { shell: true }); }\nrun('pnpm', ['i']);" }),
      ).toEqual([]);
      const dynamic = run({
        'b.ts': "function run(cmd, args) { return spawn(cmd, args, { shell: true }); }\nrun('pnpm', [process.argv[2]]);",
      });
      expect(dynamic).toHaveLength(1);
      expect(dynamic[0]?.message).toContain('under a `shell` option');
      expect(dynamic[0]?.message).not.toContain('without a shell');
    });
  });

  describe('scopes', () => {
    test('two functions that each declare const cmd never see each other', () => {
      expect(
        run({
          'a.ts': "function a() { const cmd = 'pnpm'; return cmd; }\nfunction b() { const cmd = 'git'; spawn(cmd, ['status']); }",
        }),
      ).toEqual([]);
      expect(
        run({
          'b.ts': "function a() { const cmd = 'git'; return cmd; }\nfunction b() { const cmd = 'pnpm'; spawn(cmd, ['x']); }",
        }),
      ).toHaveLength(1);
    });

    test('a parameter shadows a const of the same name', () => {
      expect(run({ 'a.ts': "const cmd = 'pnpm';\nfunction go(cmd) { spawn(cmd, []); }" })).toEqual([]);
    });

    test('finds a spawn inside new Promise within a wrapper', () => {
      const violations = run({
        'a.ts': "function run(cmd) { return new Promise((resolve) => { spawn(cmd, []).on('exit', resolve); }); }\nrun('pnpm');",
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toContain('run() -> spawn');
    });
  });

  describe('how child_process is bound', () => {
    const bare = (files: Record<string, string>) => runSync(createSpawnCmdShimSafeRule(), createFixture(files).context());

    test('a shell spawn of a command held in a const, with literal arguments, is not reported', () => {
      expect(run({ 'a.ts': "const cmd = 'pnpm';\nspawn(cmd, ['i'], { shell: true });" })).toEqual([]);
      expect(run({ 'b.ts': "const cmd = 'pnpm';\nspawn(cmd, [process.argv[2]], { shell: true });" })).toHaveLength(1);
    });

    test('reads a require inside a function, a top-level await import and promisify under a new name', () => {
      const violations = bare({
        'a.cjs': "function go() {\n  const { spawn } = require('node:child_process');\n  spawn('pnpm', []);\n}",
        'b.mjs': "const { spawnSync } = await import('node:child_process');\nspawnSync('pnpm', []);",
        'c.mjs': "const cp = await import('node:child_process');\ncp.execFileSync('pnpm', []);",
        'd.ts': "import { execFile } from 'node:child_process';\nimport { promisify } from 'node:util';\nconst run = promisify(execFile);\nawait run('pnpm', ['i']);",
        'e.ts': "import { execFile } from 'child_process';\nimport * as util from 'util';\nconst run = util.promisify(execFile);\nawait run('pnpm', ['i']);",
      });
      expect(violations.map((v) => v.file)).toEqual(['a.cjs', 'b.mjs', 'c.mjs', 'd.ts', 'e.ts']);
    });

    test('a promisified function that is not from child_process is not reported', () => {
      expect(
        bare({ 'a.ts': "import { promisify } from 'node:util';\nimport { execFile } from 'tinyexec';\nconst run = promisify(execFile);\nawait run('pnpm', []);\nrequire('child_process');" }),
      ).toEqual([]);
    });

    test('a local const or parameter that shadows the import is not reported', () => {
      expect(
        bare({
          'a.ts': "import { spawn } from 'node:child_process';\nfunction go() {\n  const spawn = makeSpawn();\n  spawn('pnpm', []);\n}",
          'b.ts': "import { spawn } from 'node:child_process';\nfunction go(spawn) {\n  spawn('pnpm', []);\n}",
          'c.ts': "import * as cp from 'node:child_process';\nfunction go(cp) {\n  cp.spawn('pnpm', []);\n}",
        }),
      ).toEqual([]);
      expect(
        bare({ 'd.ts': "import { spawn } from 'node:child_process';\nfunction go() {\n  spawn('pnpm', []);\n}" }),
      ).toHaveLength(1);
    });

    test('follows a var in a nested block to its function scope, the import = require form, and a destructured namespace', () => {
      const violations = bare({
        'a.cjs': "if (flag) {\n  var cp = require('child_process');\n}\ncp.spawn('pnpm', []);",
        'b.cjs': "function go() {\n  if (flag) { var spawn = require('node:child_process').spawn; }\n  spawn('pnpm', []);\n}",
        'c.ts': "import cp = require('node:child_process');\ncp.spawnSync('pnpm', []);",
        'd.ts': "import * as cp from 'node:child_process';\nimport * as util from 'node:util';\nconst { execFile } = cp;\nconst run = util.promisify(execFile);\nawait run('pnpm', ['i']);",
        'e.ts': "import * as cp from 'node:child_process';\nconst { spawn: launch } = cp;\nlaunch('pnpm', []);",
        'f.cjs': "const run = require('child_process').execFileSync;\nrun('pnpm', []);",
        'g.mjs': "let go = (await import('node:child_process')).spawnSync;\ngo('pnpm', []);",
        'h.cjs': "var { x } = {};\nconst notSpawn = require('child_process').exec;\nnotSpawn('pnpm install');",
      });
      expect(violations.map((v) => v.file)).toEqual(['a.cjs', 'b.cjs', 'c.ts', 'd.ts', 'e.ts', 'f.cjs', 'g.mjs']);
    });

    test('a var in a nested function does not leak out as the import', () => {
      expect(
        bare({
          'a.cjs': "const cp = require('child_process');\nfunction go() {\n  var cp = other();\n  cp.spawn('pnpm', []);\n}",
        }),
      ).toEqual([]);
    });
  });
});
