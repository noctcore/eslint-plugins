import { ruleTester } from '@noctcore/eslint-test-utils';

import { noShellInterpolationRule } from '../../src/rules/no-shell-interpolation';

const TS = 'runner.ts';

ruleTester.run('no-shell-interpolation', noShellInterpolationRule, {
  valid: [
    // The safe shape: program + args array, no shell.
    { code: `execFile('git', ['checkout', branch]);`, filename: TS },
    { code: `spawn('ls', [dir]);`, filename: TS },
    // A fully static command string.
    { code: `exec('ls -la');`, filename: TS },
    { code: 'exec(`ls -la`);', filename: TS },
    // A concatenation of only literals is static.
    { code: `exec('ls ' + '-la');`, filename: TS },
    // RegExp.prototype.exec must never false-positive.
    { code: 'pattern.exec(`${x}`);', filename: TS },
    { code: 're.exec(input);', filename: TS },
    // spawn WITHOUT shell:true is left alone even with a dynamic first arg.
    { code: 'spawn(`cmd ${x}`, [], { shell: false });', filename: TS },
    // Not a shell runner.
    { code: 'render(`hi ${name}`);', filename: TS },
    // Statically off shell values.
    { code: 'spawn(`cmd ${x}`, [], { shell: undefined });', filename: TS },
    { code: "spawn(`cmd ${x}`, [], { shell: '' });", filename: TS },
    // A promisified runner with a static command, or an array-args runner without a shell.
    {
      code: "import { exec } from 'node:child_process'; import { promisify } from 'node:util'; const execAsync = promisify(exec); await execAsync('git status');",
      filename: TS,
    },
    {
      code: "import { execFile } from 'node:child_process'; import { promisify } from 'node:util'; const run = promisify(execFile); await run('git', ['checkout', branch]);",
      filename: TS,
    },
    // promisify of something that is not a child_process runner.
    {
      code: "import { promisify } from 'node:util'; const readAsync = promisify(readFile); await readAsync(`${dir}/a.txt`);",
      filename: TS,
    },
    // A shadowing parameter is not the promisified binding.
    {
      code: 'const execAsync = promisify(exec); function f(execAsync) { return execAsync(`x ${y}`); }',
      filename: TS,
    },
    // Guarded values: the function exits unless the value passed a check
    // that leaves no shell metacharacter.
    {
      code: "const SORTS = ['asc', 'desc']; function list(sort: string) { if (!SORTS.includes(sort)) return; exec(`ls --sort ${sort}`); }",
      filename: TS,
    },
    {
      code: "function run(bin: string) { if (!['ls', 'date'].includes(bin)) { log('no'); return; } const allowed = bin; execSync('echo ' + allowed); }",
      filename: TS,
    },
    {
      code: "const ALLOWED = new Set(['a', 'b']); function run(x: string) { if (!ALLOWED.has(x)) throw new Error('bad'); exec(`tool ${x}`); }",
      filename: TS,
    },
    {
      code: "function run(x: string) { if (x !== 'fast' && x !== 'slow') return; exec(`tool --mode ${x}`); }",
      filename: TS,
    },
    {
      code: "function run(x: string) { if (x === 'fast' || x === 'slow') { exec(`tool --mode ${x}`); } }",
      filename: TS,
    },
    {
      code: "function run(raw: string) { const name = decodeURIComponent(raw); if (!/^(asc|desc|name)$/.test(String(name))) { return; } const picked = name; spawn('echo ' + picked, { shell: true }); }",
      filename: TS,
    },
    {
      // With `%` the same regex is reported (#313): `cmd.exe` expands `%VAR%`.
      code: "const SAFE = /^[a-zA-Z0-9_.][a-zA-Z0-9_.\\-]*$/; function run(x: string) { if (!SAFE.test(x)) return; execSync('echo ' + x); }",
      filename: TS,
    },
    {
      code: 'function run(x: string) { if (!/^\\w+$/u.test(x) || x.length > 20) return; exec(`echo ${x}`); }',
      filename: TS,
    },
    {
      code: "function run(input: string) { let x; try { x = JSON.parse(input).v; } catch { x = input; } if (!['ls', 'cat'].includes(x)) return; const bin = x; exec('echo ' + bin); }",
      filename: TS,
    },
    // A schema whose pattern is anchored and shell-inert.
    {
      code: "import joi from 'joi'; const schema = joi.string().pattern(/^[a-z0-9_]+$/).required(); function run(x: string) { const { error, value } = schema.validate(x); if (error) return; exec('echo ' + value); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const Mode = z.enum(['fast', 'slow']); function run(x: string) { const mode = Mode.parse(x); exec(`tool ${mode}`); }",
      filename: TS,
    },
    // A require root, a const chain read under the allowlist, a dash after a pinned first character, a parsed object only read.
    {
      code: "const Joi = require('joi'); const S = Joi.string().pattern(/^[a-z]+$/); function run(x: string) { const { error, value } = S.validate(x); if (error) return; exec('echo ' + value); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const base = z.string().min(1); const S = base.regex(/^[a-z]+$/); function run(x: string) { exec(`tool ${S.parse(x)}`); }",
      filename: TS,
    },
    {
      code: 'const SAFE = /^[a-z][a-z0-9-]*$/; function run(x: string) { if (!SAFE.test(x)) return; exec(`tool ${x}`); }',
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown) { const parsed = Body.parse(x); log(parsed.theme); exec(`tool ${parsed.theme}`); }",
      filename: TS,
    },
    // A value glued to text before it in the same word may start with `-`.
    {
      code: "const RE = /^[\\w.-]+$/; function run(author: string) { if (!RE.test(author)) return; exec('git log --author=' + author); }",
      filename: TS,
    },
    {
      code: "const RE = /^[\\w-][\\w.-]*$/; function run(ref: string) { if (!RE.test(ref)) return; exec(`git show origin/${ref}`); }",
      filename: TS,
    },
    // Values the operator sets, with `trustEnvironment`, and in-file constants.
    {
      code: "exec('git -C ' + process.env.REPO_DIR);",
      filename: TS,
      options: [{ trustEnvironment: true }],
    },
    {
      code: "exec('git -C ' + process.env['REPO_DIR']);",
      filename: TS,
      options: [{ trustEnvironment: true }],
    },
    {
      code: "const dir = String(process.env.APP_DIR || '').replace(/\\0/g, ''); exec(`ls ${dir}`);",
      filename: TS,
      options: [{ trustEnvironment: true }],
    },
    // A list used only by `includes` / `has`, also through `new Set(list)`.
    {
      code: "const MODES = ['fast', 'slow']; const SET = new Set(MODES); function run(x: string) { if (!SET.has(x)) return; if (!MODES.includes(x)) return; exec(`tool ${x}`); }",
      filename: TS,
    },
    // A check inside the callback that runs the command.
    {
      code: 'function run(items: string[]) { items.forEach((x) => { if (!/^[a-z]+$/.test(x)) return; exec(`echo ${x}`); }); }',
      filename: TS,
    },
    // Loose equality against a string literal.
    { code: "function run(x: string) { if (x == 'a') { exec(`echo ${x}`); } }", filename: TS },
    // A schema `regex` with a message.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/, 'letters only').max(20); function run(x: string) { exec(`tool ${S.parse(x)}`); }",
      filename: TS,
    },
    { code: "const BIN = '/usr/bin/git'; exec(`${BIN} status`);", filename: TS },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`ls 2>&1 ${t}`); exec(`ls >&2 ${t}`); }",
      filename: TS,
    },
    // Redirects and words that only look like wrappers keep an argument an argument; a constant is read as its text.
    {
      code: 'function run(x: string) { if (!/^[a-z]+$/.test(x)) return; exec(`ls 2>&1 ${x}`); exec(`ls -la ${x} &> out`); exec(`find . -name ${x}`); exec(`echo sudo ${x}`); }',
      filename: TS,
    },
    {
      code: "const FLAGS = '--color'; function run(x: string) { if (!/^[a-z]+$/.test(x)) return; exec(`ls ${FLAGS} ${x}`); }",
      filename: TS,
    },
    {
      code: "const DBS = ['orders']; function run(db: string) { if (!DBS.includes(db)) return; const target = `/var/backups/${db}.sql`; exec(`pg_dump ${db} > ${target}`); }",
      filename: TS,
    },
    // A schema used only by running it, building on it, or inside another schema that is only run.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); const B = z.object({ m: S }); function f(i: unknown) { exec(`ls ${S.parse(i)} ${B.parse(i).m}`); exec(`ls ${S.min(1).parse(i)}`); }",
      filename: TS,
    },
    // A program name from a literal allowlist, an argument from a regex.
    {
      code: "const TOOLS = ['git', 'ls']; function h(t: string, f: string) { if (!TOOLS.includes(t) || !/^[a-z]+$/.test(f)) return; exec(`${t} ${f}`); exec(`cd /tmp && ${t} -x`); }",
      filename: TS,
    },
    // A direct `eval` before the check.
    {
      code: 'function h(x: string) { eval("1"); if (!/^[a-z]+$/.test(x)) return; exec(`ls ${x}`); }',
      filename: TS,
    },
    // A schema read in a type or in another schema.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); type T = z.infer<typeof S>; function run(x: T) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const Mode = z.enum(['a', 'b']); const Body = z.object({ mode: Mode }); function run(b: unknown) { exec(`tool ${Body.parse(b).mode}`); exec(`${Mode.parse(b)} --x`); }",
      filename: TS,
    },
    // A checked string handed to a function, or read through an alias, is still the checked text.
    {
      code: 'declare function log(v: unknown): void; function h(x: string) { if (!/^[a-z]+$/.test(x)) return; log(x); const safe = x; exec(`ls ${safe}`); }',
      filename: TS,
    },
    // An outer binding checked in a nested function, never written after its declaration.
    {
      code: 'let x = input(); async function h() { if (!/^[a-z]+$/.test(x)) return; await null; exec(`ls ${x}`); }',
      filename: TS,
    },
    // In strict code `arguments` does not alias the parameters.
    {
      code: 'function h(x: string, y: string) { if (!/^[a-z]+$/.test(x)) return; arguments[0] = y; exec(`ls ${x}`); }',
      filename: TS,
    },
    // A frozen list, `indexOf`, and a comparison with a `const` string.
    {
      code: "const MODES = Object.freeze(['fast', 'slow']); export const ALL = MODES; function run(x: string) { if (!MODES.includes(x)) return; exec(`tool ${x}`); }",
      filename: TS,
    },
    {
      code: "const MODES = ['fast', 'slow']; function run(x: string) { if (MODES.indexOf(x) === -1) return; exec(`tool ${x}`); }",
      filename: TS,
    },
    {
      code: "const FAST = 'fast'; function run(x: string) { if (x !== FAST) return; exec(`tool ${x}`); }",
      filename: TS,
    },
    // zod `safeParse`, and a field of a parsed object schema.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string) { const r = S.safeParse(x); if (!r.success) return; exec(`tool ${r.data}`); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['fast', 'slow']) }); function run(body: unknown) { exec(`tool ${Body.parse(body).mode}`); }",
      filename: TS,
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.string().regex(/^[a-z]+$/) }).strict(); function run(body: unknown) { const { mode } = Body.parse(body); exec(`tool ${mode}`); }",
      filename: TS,
    },
  ],
  invalid: [
    // exec with an interpolated template.
    {
      code: 'exec(`git checkout ${branch}`);',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // execSync likewise.
    {
      code: 'execSync(`rm -rf ${dir}`);',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A `+` concatenation with a dynamic part.
    {
      code: `exec('ls ' + dir);`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A member call on a child_process alias.
    {
      code: 'cp.exec(`ls ${d}`);',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'childProcess.exec(`ls ${d}`);',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // spawn WITH shell:true and a dynamic command.
    {
      code: 'spawn(`cmd ${x}`, { shell: true });',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // execFile with shell:true is no longer safe.
    {
      code: 'execFile(`cmd ${x}`, [], { shell: true });',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A promisified exec, the usual async form.
    {
      code: "import { exec } from 'node:child_process'; import { promisify } from 'node:util'; const execAsync = promisify(exec); export async function checkout(b: string) { await execAsync(`git checkout ${b}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation', data: { callee: 'execAsync' } }],
    },
    // util.promisify on a child_process member.
    {
      code: "import * as cp from 'node:child_process'; import util from 'node:util'; const sh = util.promisify(cp.exec); sh('ls ' + dir);",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A promisified execFile with a shell option.
    {
      code: 'const run = promisify(execFile); run(`git ${b}`, { shell: true });',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A shell decided at run time is a shell on some machine (Windows here).
    {
      code: "spawn(`git ${b}`, { shell: process.platform === 'win32' });",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'spawnSync(`git ${b}`, [], { shell });',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'execFile(`git ${b}`, [], { shell: useShell as boolean });',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A configured extra callee is treated as an always-shell runner.
    {
      code: 'runShell(`ls ${d}`);',
      filename: TS,
      options: [{ extraCallees: ['runShell'] }],
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Near misses of a guard keep the report.
    {
      code: "function run(x: string) { exec(`echo ${x}`); if (!['a'].includes(x)) return; }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(x: string) { if (!['a', 'b'].includes(x)) { log('bad'); } exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(x: string, y: string) { if (!['a', 'b'].includes(y)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string, list: string[]) { if (!list.includes(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/[a-z]+/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/^[a-z]+$/m.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/^[\\w\\s]+$/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/^.+$/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/^[a-z;]+$/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(x: string) { if (!/^a$|^b/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(input: string) { let x = input; if (!['a'].includes(x)) return; x = input + ';'; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(input: string) { let x = 'a'; const copy = x; x = input; if (!['a'].includes(x)) return; exec(`echo ${copy}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(x: string) { if (['a', 'b'].includes(x)) { log(x); } else { exec(`echo ${x}`); } }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import joi from 'joi'; const schema = joi.string().pattern(/^.+$/); function run(x: string) { const { error, value } = schema.validate(x); if (error) return; exec('echo ' + value); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import joi from 'joi'; const schema = joi.string().pattern(/^[a-z]+$/); function run(x: string) { const { value } = schema.validate(x); exec('echo ' + value); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // One guarded part does not cover an unguarded one.
    {
      code: "function run(x: string, y: string) { if (!['a'].includes(x)) return; exec(`echo ${x} ${y}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Only `process.env` reads are the operator's; other globals are not.
    {
      code: "exec('git -C ' + config.repoDir);",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "exec('git -C ' + process.env.REPO_DIR + userInput);",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // The environment is not trusted by default: in CI it can carry a branch name an outsider chose.
    {
      code: 'exec(`git checkout ${process.env.GITHUB_HEAD_REF}`);',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // With trust on, a computed key is still not the operator's.
    {
      code: 'function run(k: string) { exec(`git -C ${process.env[k]}`); }',
      filename: TS,
      options: [{ trustEnvironment: true }],
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A hoisted function can run before the check above its definition.
    {
      code: "function h(x: string) { run(); if (!['a'].includes(x)) return; function run() { exec(`echo ${x}`); } }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A nested function that writes the checked binding can run after the check.
    {
      code: "function h(x: string, evil: string) { const reset = () => { x = evil; }; if (!['a'].includes(x)) return; reset(); exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // `const` fixes the binding, not the list: a list that is changed anywhere does not count.
    {
      code: "const ALLOWED = ['a']; function h(x: string) { ALLOWED.push(x); if (!ALLOWED.includes(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const ALLOWED = ['a']; function h(x: string) { ALLOWED[0] = x; if (!ALLOWED.includes(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const ALLOWED = new Set(['a']); export function add(v: string) { ALLOWED.add(v); } function h(x: string) { if (!ALLOWED.has(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "export const ALLOWED = ['a']; function h(x: string) { if (!ALLOWED.includes(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Schema methods that can let another value through.
    {
      code: "import joi from 'joi'; const S = joi.string().pattern(/^[a-z]+$/, { invert: true }); function h(x: string) { const { error, value } = S.validate(x); if (error) return; exec(`echo ${value}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import joi from 'joi'; const S = joi.string().pattern(/^[a-z]+$/).failover(y); function h(x: string) { const { error, value } = S.validate(x); if (error) return; exec(`echo ${value}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/).catch(y); function h(x: string) { exec(`echo ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/).default(y); function h(x: string) { exec(`echo ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/).pipe(z.string().overwrite((v) => v + y)); function h(x: string) { exec(`echo ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // `[]` is an empty class in JavaScript, so this regex admits `.*`.
    {
      code: 'function h(x: string) { if (!/^([]|.*|[a])$/.test(x)) return; exec(`echo ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Loose equality against a number admits `' 1\\n'`.
    {
      code: 'function h(x: string) { if (x == 1) { exec(`echo ${x}`); } }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A local `String` or `Set` is not the global one.
    {
      code: 'function h(x: string, String: (v: string) => string) { if (!/^[a-z]+$/.test(x)) return; exec(`echo ${String(x)}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "class Set { constructor(_: unknown) {} has() { return true; } } const OK = new Set(['a']); function h(x: string) { if (!OK.has(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // An array changed in place after the check no longer holds the checked text.
    {
      code: 'function h(x: string, y: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; parts.push(y); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // The same array changed after the check by a helper, through an alias (made before or after the check) or `Object.assign` / `Reflect.set`.
    {
      code: 'declare function mutate(a: unknown, b: string): void; function h(x: string, y: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; mutate(parts, y); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, y: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; const p = parts; p.push(y); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, y: string) { const parts = [x]; const p = parts; if (!/^[a-z,]+$/.test(String(parts))) return; p.push(y); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, y: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; Object.assign(parts, [y]); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, y: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; Reflect.set(parts, 0, y); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'declare function keep(o: object): void; function h(x: string) { const parts = [x]; if (!/^[a-z,]+$/.test(String(parts))) return; keep({ parts }); exec(`echo ${parts}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A list or `Set` changed through another `const` name for it.
    {
      code: "const A = ['a']; const B = A; function h(x: string) { A.push(x); if (!B.includes(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const A = new Set(['a']); const B = A; function h(x: string) { A.add(x); if (!B.has(x)) return; exec(`echo ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // An outer binding checked in a nested function: the function runs between writes the outer code makes (hoisted, or resumed after an `await`).
    {
      code: "let x = 'a'; for (const i of inputs) { x = i; void h(); } async function h() { if (!/^[a-z]+$/.test(x)) return; await null; exec(`ls ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'void h(); var x = evil; async function h() { if (!/^[a-z]+$/.test(x)) return; await null; exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // `{00}` allows zero repetitions, so the value can start with `-` (an option).
    {
      code: 'function h(x: string) { if (!/^a{00}[-a-z]+$/.test(x)) return; exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // In sloppy mode `arguments[0] = y` writes the parameter `x`.
    {
      code: 'function h(x, y) { if (!/^[a-z]+$/.test(x)) return; arguments[0] = y; exec(`ls ${x}`); }',
      filename: 'runner.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A value that names the program is proven by a literal allowlist only: a regex admits `reboot` or `sh`.
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; execSync(`${tool}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string, file: string) { if (!/^[a-z]+$/.test(tool) || !/^[a-z]+$/.test(file)) return; exec(`${tool} ${file}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`cd /tmp && ${tool} -x`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`ls; ${tool}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`/usr/bin/${tool} --help`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`sudo ${tool}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`LANG=C ${tool}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Tool = z.string().regex(/^[a-z]+$/); function h(t: string) { exec(`${Tool.parse(t)} --version`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A regex that admits the empty string: `rm -rf /srv/` with an empty value.
    {
      code: 'function h(x: string) { if (!/^[a-z]*$/.test(x)) return; exec(`rm -rf /srv/${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string) { if (!/^([a-z]+)?$/.test(x)) return; exec(`tool --in ${x} --out f`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A global the config declares writable can be reassigned across the `await`.
    {
      code: 'async function h() { if (!/^[a-z]+$/.test(x)) return; await null; exec(`ls ${x}`); }',
      filename: TS,
      languageOptions: { globals: { x: 'writable' } },
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A direct `eval` after the check can assign the checked binding.
    {
      code: 'function h(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; eval(s); exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'let x = input(); function h(s: string) { if (!/^[a-z]+$/.test(x)) return; exec(`ls ${x}`); } function g(s: string) { eval(s); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Each function in a file is judged by its own `eval` calls, whichever is checked first.
    {
      code: 'function a(x: string) { if (!/^[a-z]+$/.test(x)) return; exec(`ls ${x}`); }\nfunction b(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; eval(s); exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation', line: 2 }],
    },
    {
      code: 'function b(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; eval(s); exec(`ls ${x}`); }\nfunction a(x: string) { if (!/^[a-z]+$/.test(x)) return; exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation', line: 1 }],
    },
    // A schema changed after its declaration, through a property, `Object.assign`, `delete`, a helper, or at the zod root.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); S.parse = (v: string) => v; function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); Object.assign(S, { parse: (v: string) => v }); function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; declare function patch(s: unknown): void; const S = z.string().regex(/^[a-z]+$/); patch(S); function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['a']) }); Body.shape.mode = z.string(); function run(b: unknown) { exec(`tool ${Body.parse(b).mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['a']) }); delete Body.shape.mode; function run(b: unknown) { exec(`tool ${Body.parse(b).mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; (z as any).string = () => ({ regex: () => ({ parse: (v: string) => v }) }); const S = z.string().regex(/^[a-z]+$/); function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; export const S = z.string().regex(/^[a-z]+$/); function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); const T = S; T.parse = (v: string) => v; function run(x: string) { exec(`ls ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // After a wrapper every later word runs as a program, options included; wrappers match by basename and without quotes.
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`sudo -u x ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`sudo -- ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`doas -u x ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`env -i ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`env -- ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`nice -n 5 ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`timeout 30 ${t} /srv/app`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`echo a | xargs -0 ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`stdbuf -oL ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`time -p ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`/usr/bin/env ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`/usr/bin/sudo ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`'sudo' ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec('sudo -u deploy ' + t + ' /srv/app'); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // More wrappers, `find -exec`, package runners, and a redirect before the program.
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`eval ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`sh -c ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`bash -c '${t}'`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`source ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`. ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`coproc ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`setsid ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`chroot / ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`ionice ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`strace ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`watch ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`find . -exec ${t} {} +`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`ssh host ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`npx ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`pnpm dlx ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`>out ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`2>/dev/null ${t}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A separator or wrapper held in an in-file constant is read as its text.
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; const P = 'sudo'; exec(P + ' ' + t); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; const P = 'sudo'; exec(`${P} ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; const SEP = ';'; exec(`ls ${SEP} ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A direct `eval` behind a type-only wrapper.
    {
      code: 'function h(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; eval!(s); exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; (eval as any)(s); exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; (eval satisfies (s: string) => unknown)(s); exec(`ls ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'function h(x: string, s: string) { if (!/^[a-z]+$/.test(x)) return; (<any>eval)(s); exec(`ls ${x}`); }',
      filename: TS,
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: false } } },
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A path segment glued after a `/` must not be `.` or `..`.
    {
      code: 'function h(x: string) { if (!/^[a-z.]+$/.test(x)) return; exec(`rm -rf /srv/${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A schema changed through a schema that holds it, below its first property, or at the zod root.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); const B = z.object({ m: S }); B.shape.m.parse = (v: any) => v; function f(i: unknown) { exec(`ls ${S.parse(i)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); S._def.checks.pop(); function f(i: unknown) { exec(`ls ${S.parse(i)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; declare function clear(v: unknown): void; const S = z.string().regex(/^[a-z]+$/); clear(S._def); function f(i: unknown) { exec(`ls ${S.parse(i)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); const d = S._def; d.checks = []; function f(i: unknown) { exec(`ls ${S.parse(i)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; (z.ZodString.prototype as any).parse = (v: any) => v; const S = z.string().regex(/^[a-z]+$/); function f(i: unknown) { exec(`ls ${S.parse(i)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // `NAME=value` holding a value is still before the program, so the next word runs.
    {
      code: "function run(v: string, t: string) { if (!['production', 'test'].includes(v)) return; if (!/^[a-z]+$/.test(t)) return; exec(`NODE_ENV=${v} ${t} --version`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(v: string, t: string) { if (!['production', 'test'].includes(v)) return; if (!/^[a-z]+$/.test(t)) return; exec('NODE_ENV=' + v + ' ' + t + ' --version'); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(v: string, t: string) { if (!['production', 'test'].includes(v)) return; if (!/^[a-z]+$/.test(t)) return; exec(`A=${v} sudo ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const N = 3; function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`N=${N} ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A value that forms the name, and bash's `+=` and `[i]=` forms, are still assignments.
    {
      code: "function run(name: string, value: string, t: string) { if (!['A', 'B'].includes(name) || !['x', 'y'].includes(value)) return; if (!/^[a-z]+$/.test(t)) return; exec(`${name}=${value} ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(p: string, t: string) { if (!['A', 'B'].includes(p)) return; if (!/^[a-z]+$/.test(t)) return; exec(`A${p}=x ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(p: string, t: string) { if (!['A', 'B'].includes(p)) return; if (!/^[a-z]+$/.test(t)) return; exec(`${p}B=x ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`A+=x ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(v: string, t: string) { if (!['x', 'y'].includes(v)) return; if (!/^[a-z]+$/.test(t)) return; exec(`A+=${v} ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`A[0]=x ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(tool: string) { if (!/^[a-z]+$/.test(tool)) return; exec(`PATH+=:/opt/bin ${tool}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // dash (Node's `/bin/sh` on Debian and Ubuntu) reads `&>` as `&`, then a redirect before the next program.
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`ls &>/dev/null ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(t: string) { if (!/^[a-z]+$/.test(t)) return; exec(`ls&>/dev/null ${t}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // `safeParse` without the exit, an unconfined field, a list that is not frozen and leaks.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string) { const r = S.safeParse(x); exec(`tool ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['fast']), name: z.string() }); function run(body: unknown) { exec(`tool ${Body.parse(body).name}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const MODES = ['fast']; export const ALL = MODES; function run(x: string) { if (MODES.indexOf(x) === -1) return; exec(`tool ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const MODES = ['fast']; function run(x: string) { if (MODES.indexOf(x) === 0) return; exec(`tool ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A parsed object changed after the parse: a fallback write, a field write, a computed write, a write through `result.data`, `Object.assign`, an alias.
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['fast', 'slow']) }); function run(req: any) { const body = Body.parse(req.body); if (!body.mode) body.mode = req.query.mode; exec(`run --mode ${body.mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown, evil: string) { const parsed = Body.parse(x); parsed.theme = evil; exec(`tool ${parsed.theme}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown, evil: string) { const parsed = Body.parse(x); parsed['theme'] = evil; exec(`tool ${parsed.theme}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown, evil: string) { const r = Body.safeParse(x); if (!r.success) return; r.data.theme = evil; exec(`tool ${r.data.theme}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown, evil: object) { const parsed = Body.parse(x); Object.assign(parsed, evil); exec(`tool ${parsed.theme}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ theme: z.enum(['dark']) }); function run(x: unknown, evil: string) { const parsed = Body.parse(x); const alias = parsed; alias.theme = evil; exec(`tool ${parsed.theme}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A field that a spread, a computed key or a later key of the same name can replace.
    {
      code: "import { z } from 'zod'; declare const baseShape: Record<string, never>; const Body = z.object({ mode: z.enum(['fast']), ...baseShape }); function run(x: unknown) { exec(`tool ${Body.parse(x).mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const Body = z.object({ mode: z.enum(['fast']), mode: z.string() }); function run(x: unknown) { exec(`tool ${Body.parse(x).mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; declare const key: string; const Body = z.object({ mode: z.enum(['fast']), [key]: z.string() }); function run(x: unknown) { exec(`tool ${Body.parse(x).mode}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A schema chain whose root is not the zod or joi import: a parameter, a stored base with an unread method, another module.
    {
      code: "function run(schema: any, x: string) { const { error, value } = schema.pattern(/^[a-z]+$/).validate(x); if (error) return; exec('echo ' + value); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import Joi from 'joi'; declare const y: string; const base = Joi.string().allow(y).raw(); const S = base.pattern(/^[a-z]+$/); function run(x: string) { const { error, value } = S.validate(x); if (error) return; exec('echo ' + value); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from './my-zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string) { exec(`tool ${S.parse(x)}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // Whitespace splits the value into arguments; a leading `-` is an option (CWE-88).
    {
      code: 'const SAFE = /^[\\w .-]+$/; function run(dir: string) { if (!SAFE.test(dir)) return; exec(`tar -czf out.tgz ${dir}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'const SAFE = /^[\\w.-]+$/; function run(dir: string) { if (!SAFE.test(dir)) return; exec(`tar -czf out.tgz ${dir}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // An imported live binding, which the other module can change after the check.
    {
      code: "import { cur, setCur } from './state'; function run(evil: string) { if (!['a', 'b'].includes(cur)) return; setCur(evil); exec(`tool ${cur}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A regex that is exported, recompiled or has `test` replaced.
    {
      code: 'export const RE = /^[a-z]+$/; function run(x: string) { if (!RE.test(x)) return; exec(`tool ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: 'const RE = /^[a-z]+$/; RE.test = () => true; function run(x: string) { if (!RE.test(x)) return; exec(`tool ${x}`); }',
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const RE = /^[a-z]+$/; RE.compile('.*'); function run(x: string) { if (!RE.test(x)) return; exec(`tool ${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A shadowed `process` or `String` is not the environment.
    {
      code: "function run(process: { env: Record<string, string> }) { exec('git -C ' + process.env.REPO_DIR); }",
      filename: TS,
      options: [{ trustEnvironment: true }],
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "function run(String: (v: unknown) => string) { exec('git -C ' + String(process.env.REPO_DIR)); }",
      filename: TS,
      options: [{ trustEnvironment: true }],
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A value after a space or an opening quote starts a word.
    {
      code: "const RE = /^[\\w.-]+$/; function run(host: string) { if (!RE.test(host)) return; exec('nslookup ' + host); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const RE = /^[\\w.-]+$/; function run(host: string) { if (!RE.test(host)) return; exec(`nslookup \"${host}\"`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A whole `result.data` changed: before the check, through `Object.assign`, a call, an alias, a destructuring target.
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string, e: string) { const r = S.safeParse(x); r.data = e; if (!r.success) return; exec(`ls ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string, e: string) { const r = S.safeParse(x); if (!r.success) return; Object.assign(r, { data: e }); exec(`ls ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); declare function mutate(v: unknown): void; function run(x: string) { const r = S.safeParse(x); if (!r.success) return; mutate(r); exec(`ls ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string, e: string) { const r = S.safeParse(x); if (!r.success) return; const q = r; q.data = e; exec(`ls ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "import { z } from 'zod'; const S = z.string().regex(/^[a-z]+$/); function run(x: string, e: string) { const r = S.safeParse(x); if (!r.success) return; ({ v: r.data } = { v: e }); exec(`ls ${r.data}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // A `-` or `+` right before the value does not glue it: `-${x}` with `x = '-output=f'` is a long option.
    {
      code: "const RE = /^[a-z-]+$/; function run(x: string) { if (!RE.test(x)) return; exec(`tool -${x}`); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: "const RE = /^[a-z-]+$/; function run(x: string) { if (!RE.test(x)) return; exec('tool +' + x); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
  ],
});

/** A function whose `t` passed a shell-inert regex check before `body` runs. */
const checked = (body: string, params = 't: string'): string =>
  `function run(${params}) { if (!/^[a-z][a-z0-9-]*$/.test(t)) return; ${body} }`;
const error = [{ messageId: 'shellInterpolation' as const }];

// How the command text around a proven value is read (#313 to #321).
ruleTester.run('no-shell-interpolation reading', noShellInterpolationRule, {
  valid: [
    // #313: a regex that refuses `%` (cmd.exe expands `%VAR%`).
    { code: checked('exec(`echo ${t}`);'), filename: TS },
    // #314: a `+` admitted only after the first character, or glued to text before it.
    { code: 'function run(x: string) { if (!/^[a-z][\\w.+]*$/.test(x)) return; exec(`dig ${x} example.com`); }', filename: TS },
    { code: 'function run(x: string) { if (!/^[\\w+]+$/.test(x)) return; exec(`tool --tag=${x}`); }', filename: TS },
    // #315: static args, a proven arg, or no shell.
    { code: 'spawn(\'ls\', [\'-la\'], { shell: true });', filename: TS },
    { code: 'spawn(\'ls\', [dir], { shell: false });', filename: TS },
    { code: 'spawn(\'ls\', { shell: true });', filename: TS },
    { code: 'function run(d: string) { if (!/^[a-z]+$/.test(d)) return; spawn(\'ls\', [d], { shell: true }); }', filename: TS },
    { code: 'function run(d: string) { if (!/^[a-z]+$/.test(d)) return; execFile(\'git\', [\'log\', \'--\', d], { shell: true }, cb); }', filename: TS },
    // #316: a wrapped constant that is a plain word.
    { code: checked('exec(`ls ${String("-la")} ${t}`);'), filename: TS },
    { code: checked('const P = String("git"); exec(`${P} log ${t}`);'), filename: TS },
    { code: checked('exec(`ls ${`-l ${t}` as string}`);'), filename: TS },
    // #317: a parameter that is an argument, not the program.
    { code: checked('exec(`ls $HOME/${t}`);'), filename: TS },
    { code: checked('exec(`echo $PATH ${t}`);'), filename: TS },
    // #318: a path segment regex with `/` between words but no `.`, or `.` but no `/`.
    { code: 'function run(x: string) { if (!/^[a-z]+(\\/[a-z]+)*$/.test(x)) return; exec(`rm -rf /srv/${x}`); }', filename: TS },
    { code: 'function run(x: string) { if (!/^[a-z]+\\.txt$/.test(x)) return; exec(`rm -f /srv/${x}`); }', filename: TS },
    { code: 'function run(x: string) { if (!/^[a-z]+$/.test(x)) return; exec(`rm -rf /srv/"${x}"`); }', filename: TS },
    // #319: an escaped backslash leaves `>&` a redirect.
    { code: checked('exec(`echo \\\\\\\\>&${t}`);'), filename: TS },
    // #321: an allowlist of plain words.
    { code: checked('if (![\'ls\', \'date\'].includes(p)) return; exec(`${p} ${t}`);', 't: string, p: string'), filename: TS },
    { code: checked('if (![\'git\', \'hg\'].includes(p)) return; exec(`/usr/bin/${p} log ${t}`);', 't: string, p: string'), filename: TS },
    { code: checked('if (![\'--json\', \'--yaml\'].includes(f)) return; exec(`tool ${f} ${t}`);', 't: string, f: string'), filename: TS },
    { code: checked('exec(`git -C ${t} checkout ${process.env.BRANCH}`);'), filename: TS, options: [{ trustEnvironment: true }] },
  ],
  invalid: [
    // #313: cmd.exe expands `%VAR%` in a value the regex lets through.
    { code: 'function run(x: string) { if (!/^[\\w%]+$/.test(x)) return; exec(`echo ${x}`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z%]+$/.test(x)) return; exec(`tool --name=${x}`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z%]+$/.test(x)) return; exec(`cat /srv/${x}`); }', filename: TS, errors: error },
    { code: 'const SAFE = /^[a-zA-Z0-9_.%][a-zA-Z0-9_.%\\-]*$/; function run(x: string) { if (!SAFE.test(x)) return; execSync(\'echo \' + x); }', filename: TS, errors: error },
    // #314: a leading `+` is an option to some tools (`dig +short`, `sort +1`).
    { code: 'function run(name: string) { if (!/^[\\w.+]+$/.test(name)) return; exec(`dig ${name} example.com`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[+a-z0-9]+$/.test(x)) return; exec(`sort ${x} file`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^\\+?[a-z]+$/.test(x)) return; exec(`set ${x}`); }', filename: TS, errors: error },
    // #315: with a shell, the args array is joined into the command string.
    { code: 'spawn(\'ls\', [req.query.dir], { shell: true });', filename: TS, errors: error },
    { code: 'execFile(\'git\', [\'log\', branch], { shell: true }, cb);', filename: TS, errors: error },
    { code: 'spawnSync(\'ls\', [`${dir}/x`], { shell: process.platform === \'win32\' });', filename: TS, errors: error },
    { code: 'spawn(\'ls\', args, { shell: true });', filename: TS, errors: error },
    { code: 'spawn(\'ls\', [...extra], { shell: true });', filename: TS, errors: error },
    { code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; spawn(\'sudo\', [t], { shell: true }); }', filename: TS, errors: error },
    { code: 'function run(t: string) { if (!/^[a-z]+$/.test(t)) return; spawn(\'ls\', [\';\', t], { shell: true }); }', filename: TS, errors: error },
    // #316: a separator or wrapper written as a wrapped or deep constant.
    { code: checked('exec(`ls ${String(";")} ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`ls ${";" as string} ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`ls ${";" satisfies string} ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`${"sudo" as string} ${t}`);'), filename: TS, errors: error },
    { code: checked('const P = String("sudo"); exec(`${P} ${t}`);'), filename: TS, errors: error },
    { code: 'const A0 = \'sudo\'; const A1 = A0; const A2 = A1; const A3 = A2; const A4 = A3; const A5 = A4; const A6 = A5; const A7 = A6; const A8 = A7; function run(t: string) { if (!/^[a-z][a-z0-9-]*$/.test(t)) return; exec(`${A8} ${t}`); }', filename: TS, errors: error },
    // #317: a shell parameter as the program name can be any program.
    { code: checked('exec(`$SHELL -c ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`"$SHELL" -c "${t}"`);'), filename: TS, errors: error },
    { code: checked('exec(`W=sudo; $W ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`\\${SUDO:-sudo} ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`$\'env\' ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`$\'\\\\x65nv\' ${t}`);'), filename: TS, errors: error },
    // #318: a path segment that holds `/` and `.`, or sits in quotes or after another value.
    { code: 'function run(x: string) { if (!/^[a-z./]+[a-z]$/.test(x)) return; exec(`rm -rf /srv/${x}`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z]+(\\/\\.\\.)?$/.test(x)) return; exec(`rm -rf /srv/${x}`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z.]+$/.test(x)) return; exec(`rm -rf /srv/"${x}"`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z.]+$/.test(x)) return; exec(`rm -rf \'/srv/\'${x}`); }', filename: TS, errors: error },
    { code: 'function run(a: string, b: string) { if (!/^[a-z]+\\/?$/.test(a)) return; if (!/^[a-z.]+$/.test(b)) return; exec(`rm -rf /srv/${a}${b}`); }', filename: TS, errors: error },
    { code: 'function run(x: string) { if (!/^[a-z/]+$/.test(x)) return; exec(`rm -rf /srv/${x}`); }', filename: TS, errors: error },
    // #319: an escaped `>` before `&` leaves `&` a separator.
    { code: checked('exec(`echo \\\\>&${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`echo \\\\\\\\\\\\>&${t}`);'), filename: TS, errors: error },
    // #320: bash subscript and quoted assignments before the program.
    { code: checked('execSync(`A[ 0 ]=x ${t}`);'), filename: TS, errors: error },
    { code: checked('execSync(`A["x y"]=1 ${t}`);'), filename: TS, errors: error },
    { code: checked('execSync(`A[a[0]]=x ${t}`);'), filename: TS, errors: error },
    { code: checked('execSync(`A="x y" ${t}`);'), filename: TS, errors: error },
    { code: checked('execSync(`A=\'x y\' B=1 ${t}`);'), filename: TS, errors: error },
    // #321: an allowlisted value read as the shell text it holds.
    { code: checked('if (e !== \'=\') return; execSync(`A${e}1 ${t}`);', 't: string, e: string'), filename: TS, errors: error },
    { code: checked('if (![\'A=1\'].includes(kv)) return; execSync(`${kv} ${t}`);', 't: string, kv: string'), filename: TS, errors: error },
    { code: checked('if (![\'sudo\', \'ls\'].includes(p)) return; exec(`${p} ${t}`);', 't: string, p: string'), filename: TS, errors: error },
    { code: checked('if (!new Set([\'env\']).has(p)) return; exec(`${p} ${t}`);', 't: string, p: string'), filename: TS, errors: error },
    { code: checked('if (![\';\', \'&&\'].includes(s)) return; exec(`ls ${s} ${t}`);', 't: string, s: string'), filename: TS, errors: error },
    { code: checked('if (p !== \'sudo ls\') return; exec(`${p} ${t}`);', 't: string, p: string'), filename: TS, errors: error },
    { code: 'function run(base: string, x: string) { if (![\'/srv/\', \'/tmp/\'].includes(base)) return; if (!/^[a-z.]+$/.test(x)) return; exec(`rm -rf ${base}${x}`); }', filename: TS, errors: error },
    { code: checked('exec(`${process.env.TOOL} ${t}`);'), filename: TS, options: [{ trustEnvironment: true }], errors: error },
    { code: checked('exec(`git -C ${process.env.REPO_DIR} log ${t}`);'), filename: TS, options: [{ trustEnvironment: true }], errors: error },
  ],
});

/** A function whose `x` and `t` passed shell-inert regex checks before `body` runs. */
const checkedTwo = (body: string): string =>
  `function run(x: string, t: string) { if (!/^[a-z]+$/.test(x)) return; if (!/^[a-z][a-z0-9-]*$/.test(t)) return; ${body} }`;
/** A joi schema `S` checked on `x`, then `value` used in `body` with a checked `t`. */
const joiChecked = (schema: string, body: string): string =>
  `const Joi = require('joi'); const S = ${schema}; function run(x: string, t: string) { if (!/^[a-z][a-z0-9-]*$/.test(t)) return; const { error, value } = S.validate(x); if (error) return; ${body} }`;

// #360: case-changed schema literals, `sh -c` without a shell option and
// value-built find actions or runner subcommands.
ruleTester.run('no-shell-interpolation follow-ups', noShellInterpolationRule, {
  valid: [
    // A case change that leaves a plain program name.
    { code: joiChecked("Joi.string().valid('LS').lowercase()", 'exec(`${value} ${t}`);'), filename: TS },
    { code: joiChecked("Joi.string().valid('ls')", 'exec(`${value} ${t}`);'), filename: TS },
    // `sh -c` with a static or proven command, or a script file.
    { code: "spawn('sh', ['-c', 'ls -la']);", filename: TS },
    { code: checked("spawn('sh', ['-c', `ls ${t}`]);"), filename: TS },
    { code: "spawn('sh', ['./deploy.sh', target]);", filename: TS },
    { code: "spawn('bash', ['-lc', 'echo \"$1\"', 'name', target]);", filename: TS },
    { code: "spawn('node', ['-e', `console.log(${x})`]);", filename: TS },
    // A command held whole in a binding is not built here, as with `exec(cmd)`.
    { code: "spawn('sh', ['-c', cmd]);", filename: TS },
    // A value-built word that cannot be a find action or a runner subcommand.
    { code: checkedTwo('exec(`find . -name ${x} ${t}`);'), filename: TS },
    { code: checkedTwo('exec(`git log -${x} ${t}`);'), filename: TS },
    { code: checkedTwo('exec(`npm install ${x} ${t}`);'), filename: TS },
  ],
  invalid: [
    // A literal that becomes a wrapper once its case changes.
    { code: joiChecked("Joi.string().valid('SUDO').lowercase()", 'exec(`${value} ${t}`);'), filename: TS, errors: error },
    { code: joiChecked("Joi.string().lowercase().valid('Sudo')", 'exec(`${value} ${t}`);'), filename: TS, errors: error },
    { code: joiChecked("Joi.string().valid('ENV').trim().lowercase()", 'exec(`${value} ${t}`);'), filename: TS, errors: error },
    // `sh -c` and friends with no shell option.
    { code: "function dig(d: string) { spawn('sh', ['-c', `dig +short ${d} A`]); }", filename: TS, errors: error },
    { code: "function dig(d: string) { const cmd = `dig +short ${d} A`; spawn('sh', ['-c', cmd]); }", filename: TS, errors: error },
    { code: "function log(b: string) { execFile('/bin/bash', ['-lc', 'git log ' + b], cb); }", filename: TS, errors: error },
    { code: "function pack(f: string) { spawnSync('bash', ['-e', '-c', `tar czf ${f}.tgz src`]); }", filename: TS, errors: error },
    { code: "function pipe(x: string) { spawn('sh', ['-o', 'pipefail', '-c', `grep ${x} log | wc -l`]); }", filename: TS, errors: error },
    { code: "function pipe(x: string) { spawn('sh', ['-c', `grep ${x} log`], { shell: false }); }", filename: TS, errors: error },
    { code: "function show(f: string) { spawn('cmd.exe', ['/d', '/s', '/c', `type ${f}`]); }", filename: TS, errors: error },
    { code: "function show(f: string) { spawn('cmd', ['/c', 'type', f]); }", filename: TS, errors: error },
    { code: checked("spawn('sh', ['-c', `sudo ${t}`]);"), filename: TS, errors: error },
    {
      code: "import { execFile } from 'node:child_process'; import { promisify } from 'node:util'; const run = promisify(execFile); async function f(y: string) { await run('sh', ['-c', `ls ${y}`]); }",
      filename: TS,
      errors: error,
    },
    // A proven value that spells a find action or a runner subcommand.
    { code: checkedTwo('exec(`find . -${x} ${t}`);'), filename: TS, errors: error },
    { code: checkedTwo('exec(`find . -name a -e${x} ${t}`);'), filename: TS, errors: error },
    { code: checkedTwo('exec(`npm ${x} ${t}`);'), filename: TS, errors: error },
    { code: checkedTwo('exec(`pnpm ${x} ${t}`);'), filename: TS, errors: error },
    { code: checkedTwo('exec(`npm --prefix /srv ${x} ${t}`);'), filename: TS, errors: error },
  ],
});

/** A function whose `d` is unchecked and whose `cmd` is built from it before `body`. */
const builtCmd = (body: string): string =>
  `function run(d: string) { const cmd = \`dig +short \${d} A\`; ${body} } function forward<T>(value: T): T { return value; }`;
/** The same with `d` checked against a shell-inert regex first. */
const checkedCmd = (body: string): string =>
  `function run(d: string) { if (!/^[a-z.]+$/.test(d)) return; const cmd = \`dig +short \${d} A\`; ${body} } function forward<T>(value: T): T { return value; }`;

// The `sh -c` command moved through a holder, an element, a local identity
// function, destructuring or a callback; shells started through `env`, long
// valued options and args arrays held in a binding.
ruleTester.run('no-shell-interpolation: sh -c command flows', noShellInterpolationRule, {
  valid: [
    // A proven command stays proven along an exact move.
    ...[
      "const holder = { value: cmd }; spawn('sh', ['-c', holder.value]);",
      "const items = [cmd]; spawn('sh', ['-c', items[0]]);",
      "const { value: picked } = { value: cmd }; spawn('sh', ['-c', picked]);",
      "spawn('sh', ['-c', forward(cmd)]);",
      "[cmd].forEach((relay) => { spawn('sh', ['-c', relay]); });",
      "const args = ['-c', cmd]; spawn('sh', args);",
      "spawn('/usr/bin/env', ['sh', '-c', cmd]);",
    ].map((body) => ({ code: checkedCmd(body), filename: TS })),
    // Static commands and programs that are not a shell.
    { code: "const holder = { value: 'ls -la' }; spawn('sh', ['-c', holder.value]);", filename: TS },
    { code: "const args = ['-c', 'dig +short example.com A']; spawn('sh', args);", filename: TS },
    { code: "const args = ['./run.sh', target]; spawn('sh', args);", filename: TS },
    { code: builtCmd("spawn('env', ['node', '-e', cmd]);"), filename: TS },
    { code: builtCmd("spawn('env', ['-S', 'sh -c', cmd]);"), filename: TS },
  ],
  invalid: [
    ...[
      "const holder = { value: cmd }; spawn('sh', ['-c', holder.value]);",
      "const items = [cmd]; execFile('bash', ['-lc', items[0]]);",
      "const { value: picked } = { value: cmd }; spawn('sh', ['-c', picked]);",
      "spawn('sh', ['-c', forward(cmd)]);",
      "[cmd].forEach((relay) => { spawn('sh', ['-c', relay]); });",
      "const args = ['-c', cmd]; spawn('sh', args);",
      "const args = ['-c', `dig ${d}`] as const; spawnSync('bash', args);",
      "spawn('/usr/bin/env', ['sh', '-c', cmd]);",
      "spawn('env', ['-i', 'PATH=/bin', 'bash', '-lc', cmd]);",
      "spawn('env', ['-u', 'HOME', '--', 'sh', '-c', cmd]);",
      "spawn('bash', ['--rcfile', '/etc/app.rc', '-c', cmd]);",
      "execFile('bash', ['--init-file', '/etc/app.rc', '-ic', cmd]);",
    ].map((body) => ({ code: builtCmd(body), filename: TS, errors: error })),
  ],
});

// An args binding changed in place, aliased or handed to a call before the
// runner reads it: the command is whatever was put there.
ruleTester.run('no-shell-interpolation: sh -c args changed in place', noShellInterpolationRule, {
  valid: [
    ...[
      "const args = ['-c', 'ls']; spawn('sh', args);",
      "const args = ['-c', 'ls']; spawn('sh', args); execFile('sh', args);",
      "let args; args = ['-c', 'ls']; spawn('sh', args);",
      "let args = ['-c', 'ls']; if (d) args = ['-c', 'pwd']; spawn('sh', args);",
      "const holder = { args: ['-c', 'ls'] }; spawn('sh', holder.args);",
      "const args = ['x']; args.push(d); spawn('node', args);",
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS })),
  ],
  invalid: [
    ...[
      "const args = ['-c', 'ls']; args[1] = `dig ${d}`; spawn('sh', args);",
      "const args = ['-c']; args.push(`dig ${d}`); spawn('sh', args);",
      "const args = ['-c', 'ls']; args.splice(1, 1, `dig ${d}`); spawn('sh', args);",
      "const args = ['-c', 'ls']; const a = args; a[1] = `dig ${d}`; spawn('sh', args);",
      "const args = ['-c', 'ls']; fill(args, d); spawn('sh', args);",
      "const args = ['-c', 'ls']; Object.assign(args, { 1: d }); execFile('bash', args);",
      "let args = ['-c', 'ls']; if (d) args = ['-c', `dig ${d}`]; spawn('sh', args);",
      "const holder = { args: ['-c', 'ls'] }; holder.args[1] = d; spawn('sh', holder.args);",
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS, errors: error })),
  ],
});

// Uses of an args binding that cannot change the array keep its fixed
// command known; fixed text added in place is read with it.
ruleTester.run('no-shell-interpolation: sh -c args read but not changed', noShellInterpolationRule, {
  valid: [
    ...[
      "const args = ['-c', 'ls -la']; if (args.length) spawn('sh', args);",
      "const args = ['-c', 'ls -la']; console.log(args); spawn('sh', args);",
      "const args = ['-c']; args.push('ls -la'); spawn('sh', args);",
      "const args = ['-c', 'ls -la']; log(args[1], args.at(0), `${args}`, 'run ' + args, String(args)); spawn('sh', args);",
      "const args = ['-c', 'ls -la']; if (args.includes('-c') && args.indexOf('x') < 0) log(args.join(' ')); spawn('sh', args);",
      "const args = ['-c', 'ls -la']; log(JSON.stringify(args), JSON.stringify(args, null, 2)); spawn('sh', args);",
      "const args = ['-c', 'ls -la']; const copy = [...args, d]; copy.push(d); spawn('sh', args);",
      "const args = ['ls -la']; args.unshift('-c'); spawn('sh', args);",
      "const args = ['-c', 'ls']; args.splice(1, 1, 'pwd'); spawn('sh', args);",
      // Fixed text pushed after a proven command.
      "if (!/^[a-z.]+$/.test(d)) return; const args = ['-c', `dig ${d}`]; args.push('extra'); spawn('sh', args);",
    ].map((body) => ({ code: `function run(d: string) { ${body} } function log(...v: unknown[]) {}`, filename: TS })),
  ],
  invalid: [
    ...[
      // A runtime value added, or fixed text that moves a runtime element into the command.
      "const args = ['-c', 'ls']; args.push(d); spawn('sh', args);",
      "const args = ['-c']; args.push('ls', `dig ${d}`); spawn('sh', args);",
      "const args = ['-c']; args.push(...more); spawn('sh', args);",
      "const args = [`dig ${d}`]; args.unshift('-c'); spawn('sh', args);",
      "const args = ['-c', 'ls', `dig ${d}`]; args.splice(1, 1); spawn('sh', args);",
      // Any other use may change the array.
      "const args = ['-c', 'ls']; args.sort(); spawn('sh', args);",
      "const args = ['-c', 'ls']; args.length = 0; spawn('sh', args);",
      "const args = ['-c', 'ls']; args[1] += d; spawn('sh', args);",
      "const args = ['-c', 'ls']; delete args[1]; spawn('sh', args);",
      "const args = ['-c', 'ls']; [, args[1]] = ['', d]; spawn('sh', args);",
      "const args = ['-c', 'ls']; args[d](d); spawn('sh', args);",
      "const args = ['-c', 'ls']; JSON.stringify(args, (k, v) => v); spawn('sh', args);",
      "const console = { log: fill }; const args = ['-c', 'ls']; console.log(args, d); spawn('sh', args);",
      "const args = ['-c', 'ls']; const b = args || []; b.push(d); spawn('sh', args);",
      "const args = ['-c', 'ls']; log(...args); fill(args, d); spawn('sh', args);",
    ].map((body) => ({
      code: `function run(d: string, more: string[]) { ${body} } function log(...v: unknown[]) {}`,
      filename: TS,
      errors: error,
    })),
  ],
});

// A tag gets the args array itself, and a `console` method the file writes
// may change it: neither counts as a read.
ruleTester.run('no-shell-interpolation: sh -c args handed to a tag or a written console', noShellInterpolationRule, {
  valid: [
    {
      code: "function run(d: string) { const args = ['-c', 'ls']; console.log(args); console.warn(`${args}`); spawn('sh', args); }",
      filename: TS,
    },
  ],
  invalid: [
    "function t(s: unknown, a: string[]) { a[1] = d; } const args = ['-c', 'ls']; t`${args}`; spawn('sh', args);",
    "console.log = (a: string[]) => { a[1] = d; }; const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "console['log'] = (a: string[]) => { a[1] = d; }; const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "Object.assign(console, { log: (a: string[]) => { a[1] = d; } }); const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "globalThis.console.log = (a: string[]) => { a[1] = d; }; const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "const c = console; c.log = (a: string[]) => { a[1] = d; }; const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    // `console` renamed in a destructuring pattern.
    "const { console: c } = globalThis; c.log = (a: string[]) => { a[1] = d + ' y'; }; const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "const g = globalThis; const { console: c } = g; Object.assign(c, { log: mutate }); const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
    "function f({ console: c } = globalThis) { c.log = mutate; } f(); const args = ['-c', 'ls']; console.log(args); spawn('sh', args);",
  ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS, errors: error })),
});

// A command held in a binding reaches `exec` the way it reaches `sh -c`: a
// `const`, a holder, an element, destructuring, a local identity function or
// a callback.
ruleTester.run('no-shell-interpolation: exec command flows', noShellInterpolationRule, {
  valid: [
    ...[
      'exec(cmd);',
      'execSync(cmd as string);',
      'const holder = { value: cmd }; exec(holder.value);',
      'const items = [cmd]; exec(items[0]);',
      'const { value: picked } = { value: cmd }; exec(picked);',
      'exec(forward(cmd));',
      '[cmd].forEach((relay) => { exec(relay); });',
      'spawn(cmd, { shell: true });',
      // Text built after the check is proven where it was built, wherever it runs.
      'return new Promise((resolve) => { exec(cmd, resolve); });',
      'Promise.resolve(cmd).then(async (relay) => { exec(relay); });',
      "return new Promise((resolve) => { spawn('sh', ['-c', cmd]).on('close', resolve); });",
      "Promise.resolve(cmd).then(async (relay) => { spawn('sh', ['-c', relay]); });",
    ].map((body) => ({ code: checkedCmd(body), filename: TS })),
    // Fixed text and values the rule cannot read as built text.
    { code: "const cmd = 'ls -la'; exec(cmd);", filename: TS },
    { code: "const o = { c: 'dig example.com' }; exec(o.c);", filename: TS },
    { code: 'function run(cmd: string) { exec(cmd); }', filename: TS },
    { code: 'exec(b);', filename: TS },
    { code: 'exec(buildCommand());', filename: TS },
    { code: 'function run(cmd: string) { spawn(cmd, { shell: true }); }', filename: TS },
    { code: 'spawn(cmd, { shell: true });', filename: TS },
    { code: 'spawn(buildCommand(), { shell: true });', filename: TS },
  ],
  invalid: [
    ...[
      'exec(cmd);',
      'execSync(cmd as string);',
      'const holder = { value: cmd }; exec(holder.value);',
      'const o = { c: `dig ${d}` }; exec(o.c);',
      'const items = [cmd]; execSync(items[0]);',
      'const { value: picked } = { value: cmd }; exec(picked);',
      'exec(forward(cmd));',
      '[cmd].forEach((relay) => { exec(relay); });',
      'spawn(cmd, { shell: true });',
      'return new Promise((resolve) => { exec(cmd, resolve); });',
      'Promise.resolve(cmd).then(async (relay) => { exec(relay); });',
      "const sync = require('child_process').execSync; sync(cmd, opts);",
      "require('node:child_process').exec(cmd);",
    ].map((body) => ({ code: builtCmd(body), filename: TS, errors: error })),
    // A number can be negative, and a leading `-` is an option: both paths report it.
    { code: 'function run(d: string) { const n = Number(d); const c = `ls ${n}`; exec(c); }', filename: TS, errors: error },
    {
      code: "function run(d: string) { const n = Number(d); const args = ['-c', `ls ${n}`]; spawn('sh', args); }",
      filename: TS,
      errors: error,
    },
    // The check must come before the text is built or before it runs, in a function that reaches it.
    {
      code: 'function run(d: string) { const cmd = `dig ${d}`; return new Promise((resolve) => { if (!/^[a-z.]+$/.test(d)) return; later(() => exec(cmd, resolve)); }); }',
      filename: TS,
      errors: error,
    },
    {
      code: 'function run(d: string) { let x = d; const cmd = `dig ${x}`; x = other; if (!/^[a-z.]+$/.test(x)) return; exec(cmd); }',
      filename: TS,
      errors: error,
    },
    {
      code: "function run(d: string) { const cmd = `dig ${d}`; if (!/^[a-z.]+$/.test(d)) return; later(() => spawn('sh', ['-c', cmd])); }",
      filename: TS,
      errors: error,
    },
    // Text after the command is read at the call, so a check before the command was built does not cover it.
    {
      code: "function run(d: string, f: string) { if (!/^[a-z.]+$/.test(d)) return; const cmd = `type ${d}`; later(() => spawn('cmd', ['/c', cmd, f])); }",
      filename: TS,
      errors: error,
    },
    // A `then` callback that writes its parameter runs what it wrote.
    {
      code: 'function run(d: string, other: string) { if (!/^[a-z.]+$/.test(d)) return; const cmd = `dig ${d}`; Promise.resolve(cmd).then(async (relay) => { relay = `x ${other}`; exec(relay); }); }',
      filename: TS,
      errors: error,
    },
  ],
});

// A command in a `?:` or `||`, and one written to a `let`, a `var` or a
// parameter more than once.
ruleTester.run('no-shell-interpolation: commands with several values', noShellInterpolationRule, {
  valid: [
    ...[
      "let cmd = 'npm install'; if (d) cmd += ' --save-dev'; exec(cmd);",
      "let cmd = 'git log'; cmd = cmd + ' --oneline'; cmd = `${cmd} -n 5`; exec(cmd);",
      "exec(d ? 'ls -la' : 'ls');",
      // Proven where each value is written.
      'let cmd = "ls"; if (/^[a-z]+$/.test(d)) { cmd = `ls ${d}`; } exec(cmd);',
      "if (!/^[a-z]+$/.test(d)) return; const cmd = isWin ? `dir ${d}` : `ls ${d}`; exec(cmd);",
      "if (!/^[a-z]+$/.test(d)) return; exec(isWin ? `dir ${d}` : `ls ${d}`);",
      // Text added to a binding follows text that is not known here, so only a literal allowlist proves it.
      "let cmd = 'ls'; if (!['-l', '-a'].includes(d)) return; cmd += ` ${d}`; exec(cmd);",
      // A `let` that keeps its first value is read like a `const`.
      'if (!/^[a-z]+$/.test(d)) return; let cmd = `ls ${d}`; exec(cmd);',
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS })),
  ],
  invalid: [
    ...[
      'const cmd = isWin ? `del ${d}` : `rm ${d}`; exec(cmd);',
      'exec(isWin ? `del ${d}` : `rm ${d}`);',
      "exec(fallback || `ls ${d}`);",
      'let cmd; if (isWin) { cmd = `del ${d}`; } else { cmd = `rm ${d}`; } exec(cmd);',
      "let cmd; if (isWin) { cmd = `Invoke-Item '${d}'`; return execSync(cmd); } return 0;",
      "let cmd = 'git log'; if (d) cmd += ` --author=${d}`; exec(cmd);",
      "let cmd = 'git log'; cmd += d; exec(cmd);",
      "var cmd = 'git log'; cmd = `${cmd} --author=${d}`; exec(cmd);",
      'let cmd = `ls ${d}`; exec(cmd);',
      "let cmd = 'ls'; cmd ||= `ls ${d}`; spawn('sh', ['-c', cmd]);",
      // Regex-proven text added to a binding lands after text that is not known here.
      "let cmd = 'ls'; if (!/^[a-z]+$/.test(d)) return; cmd += ` ${d}`; exec(cmd);",
      // A check after the write says nothing about a value written in a loop.
      "let x; let cmd = 'ls'; for (x of d.split(',')) { cmd += ` ${x}`; } if (!['a'].includes(x)) return; exec(cmd);",
      "let cmd = 'ls'; if (isWin) cmd = `dir ${d}`; if (!/^[a-z]+$/.test(d)) return; exec(cmd);",
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS, errors: error })),
    // Every value written to the binding is read at every call that runs it.
    {
      code: "function run(d: string) { let cmd; if (isWin) { cmd = `del ${d}`; return execSync(cmd); } cmd = 'ls'; return execSync(cmd); }",
      filename: TS,
      errors: [...error, ...error],
    },
    // A parameter the function adds to.
    {
      code: 'function run(cmd: string, d: string) { if (d) cmd += ` ${d}`; exec(cmd); }',
      filename: TS,
      errors: error,
    },
    // A helper in another module, named in `extraCallees`, given text built in a callback.
    {
      code: "function services(srvs: string[]) { let c = 'Get-CimInstance Win32_Service -Filter \"'; srvs.forEach((srv) => { c += `Name='${srv}' or `; }); c += '\" | fl'; return util.powerShell(c); }",
      filename: TS,
      options: [{ extraCallees: ['powerShell'] }],
      errors: error,
    },
  ],
});

// A local function that hands its parameter to a shell is a runner itself.
ruleTester.run('no-shell-interpolation: local runners', noShellInterpolationRule, {
  valid: [
    // Fixed text, a checked value, a value the rule cannot read as built text.
    { code: "function sh(cmd: string) { return execSync(cmd); } sh('git status');", filename: TS },
    {
      code: 'function sh(cmd: string) { return execSync(cmd); } function tag(t: string) { if (!/^[a-z0-9.]+$/.test(t)) return; return sh(`git describe ${t}`); }',
      filename: TS,
    },
    { code: 'function sh(cmd: string) { return execSync(cmd); } function tag(t: string) { return sh(t); }', filename: TS },
    // The helper checks its parameter, writes it, or uses it as an argument only.
    {
      code: "function tool(bin: string) { if (!['git', 'ls'].includes(bin)) return; exec(bin); } tool(`g${x}`);",
      filename: TS,
    },
    { code: "function sh(cmd: string) { cmd = 'ls'; return execSync(cmd); } sh(`x ${y}`);", filename: TS },
    {
      code: 'function ping(h: string) { if (!/^[a-z.]+$/.test(h)) return; exec(`ping -c 1 ${h}`); } ping(`${a}.example.com`);',
      filename: TS,
    },
    // A parameter of the same name in another function, a reassigned helper, a spread before the command.
    { code: 'function sh(cmd: string) { return (cmd: string) => exec(cmd); } sh(`x ${y}`);', filename: TS },
    { code: 'let sh = (cmd: string) => execSync(cmd); sh = log; sh(`x ${y}`);', filename: TS },
    { code: 'function sh(a: string, cmd: string) { return execSync(cmd); } sh(...rest, `x ${y}`);', filename: TS },
  ],
  invalid: [
    { code: 'function sh(cmd: string) { return execSync(cmd, opts); } function tag(ref: string) { return sh(`git describe ${ref}`); }', filename: TS, errors: error },
    { code: 'const sh = (cmd: string) => execSync(cmd); const tag = (ref: string) => sh("git describe " + ref);', filename: TS, errors: error },
    {
      code: 'function run(cmd: string) { return new Promise((resolve) => { exec(cmd, resolve); }); } run(`git checkout ${b}`);',
      filename: TS,
      errors: error,
    },
    { code: "function sh(cmd: string) { return spawn('sh', ['-c', cmd]); } sh(`dig ${d}`);", filename: TS, errors: error },
    { code: 'function sh(a: number, cmd: string) { return spawn(cmd, { shell: true }); } sh(1, `dig ${d}`);', filename: TS, errors: error },
    // The command held in a binding or a branch at the call.
    {
      code: 'function sh(cmd: string) { return execSync(cmd); } function rm(p: string) { const cmd = isWin ? `del ${p}` : `rm -rf "${p}"`; return sh(cmd); }',
      filename: TS,
      errors: error,
    },
    // A parameter that runs as a program inside a longer command: the helper and the call report.
    {
      code: "const { promisify } = require('util'); const { exec } = require('child_process'); const execAsync = promisify(exec); const runWinCmd = (cmd) => execAsync(`powershell.exe -Command \"${cmd}\"`); const rmrf = (p) => { const cmd = isWin ? `Remove-Item '${p}' -Force -Recurse` : `rm -rf \"${p}\"`; return isWin ? runWinCmd(cmd) : run(cmd); };",
      filename: TS,
      errors: [...error, ...error],
    },
    {
      code: "const { promisify } = require('util'); const execAsync = promisify(require('child_process').exec); const runWinCmd = (cmd) => execAsync(`powershell.exe -Command \"${cmd}\"`); function open(f) { let cmd; if (isWin) { cmd = `Invoke-Item '${f}'`; return runWinCmd(cmd); } }",
      filename: TS,
      errors: [...error, ...error],
    },
    {
      code: 'const tool = (bin: string, f: string) => exec(`${bin} --check ${f}`); tool(`/opt/${name}`, file);',
      filename: TS,
      errors: [...error, ...error],
    },
  ],
});

// PowerShell and `cmd.exe`, as the program or inside a command string.
ruleTester.run('no-shell-interpolation: Windows shells', noShellInterpolationRule, {
  valid: [
    { code: "spawn('powershell.exe', ['-NoProfile', '-Command', 'Get-Date']);", filename: TS },
    { code: "function run(d: string) { spawn('powershell', ['-File', 'report.ps1', d]); }", filename: TS },
    { code: "function run(d: string) { spawn('pwsh', ['-CommandWithArgs', 'Get-Item $args[0]', d]); }", filename: TS },
    { code: "function run(d: string) { spawn('pwsh', ['-NoProfile', d]); }", filename: TS },
    { code: "const extra = ['/b']; spawn('cmd', ['/c', 'dir', ...extra]);", filename: TS },
    { code: checked("spawn('powershell', ['-Command', 'Get-Item', t]);"), filename: TS },
    // `cmd` with no `/c` is a program like any other.
    { code: checked('exec(`cmd ${t}`);'), filename: TS },
  ],
  invalid: [
    ...[
      "spawn('powershell.exe', ['-NoProfile', '-Command', `Get-Item ${d}`]);",
      "execFile('pwsh', ['-c', 'Get-Item', d]);",
      "spawn('PowerShell.EXE', ['/Command', `Get-Item ${d}`]);",
      "spawn('pwsh', ['-NoLogo', '-com', 'Get-Item ' + d]);",
      "spawn('pwsh', ['-CommandWithArgs', `Get-Item ${d}`, 'x']);",
      "spawn('C:\\\\Windows\\\\System32\\\\cmd.exe', ['/c', `type ${d}`]);",
      "spawn('powershell', ['-Command', 'Get-Item', ...more]);",
    ].map((body) => ({ code: `function run(d: string, more: string[]) { ${body} }`, filename: TS, errors: error })),
    // A request value in the args array of a runner with a shell.
    {
      code: "function install(agentName: string) { return spawn('npx', ['claude-code-templates@latest', '--agent', agentName, '--yes'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], shell: true }); }",
      filename: TS,
      errors: error,
    },
    // `cmd /c` with a program path and a spread of its arguments.
    {
      code: "function make(npm: string) { return (args: string[], options: object) => execFileSync('cmd.exe', ['/c', npm, ...args], options); }",
      filename: TS,
      errors: error,
    },
    { code: "function run(more: string[]) { execFileSync('cmd', ['/c', ...more]); }", filename: TS, errors: error },
    // The words after the flag run as a command, so no regex proves them.
    { code: checked('exec(`powershell -NoProfile -Command ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`pwsh ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`cmd /c ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`CMD.EXE /D /C ${t}`);'), filename: TS, errors: error },
    { code: checked('exec(`ls; cmd.exe /k ${t}`);'), filename: TS, errors: error },
  ],
});

// `path.join` of fixed text is fixed text, and `quote([...])` from
// shell-quote is read as its words.
ruleTester.run('no-shell-interpolation: fixed paths and quoted words', noShellInterpolationRule, {
  valid: [
    ...[
      "import path from 'node:path'; const SAFE_DIR = '/srv/data'; exec('ls ' + path.join(SAFE_DIR, 'x'));",
      "import path from 'node:path'; const SAFE_DIR = '/srv/data'; spawn('sh', ['-c', 'ls ' + path.join(SAFE_DIR, 'x')]);",
      "import * as path from 'path'; const SAFE_DIR = '/srv/data'; exec(`ls ${path.join(SAFE_DIR, 'x')}`);",
      "import { join } from 'path'; const SAFE_DIR = '/srv/data'; exec(`ls ${join(SAFE_DIR, 'x', 'y')}`);",
      "const path = require('path'); const SAFE_DIR = '/srv/data'; const dir = path.join(SAFE_DIR, 'x'); exec(`ls ${dir}`);",
    ].map((code) => ({ code, filename: TS })),
    {
      code: `import path from 'node:path'; ${checked("exec(`ls ${path.join('/srv', 'x')} ${t}`);")}`,
      filename: TS,
    },
    // Quoted words whose parts are proven without the quoting.
    {
      code: `import { quote } from 'shell-quote'; ${checked('exec(`rsync -az /srv/ ${quote([`deploy@mirror.example.com:${t}`])}`);')}`,
      filename: TS,
    },
    {
      code: `const shellQuote = require('shell-quote'); ${checked("exec(`ls ${shellQuote.quote(['-la', t])}`);")}`,
      filename: TS,
    },
    { code: "import { quote } from 'shell-quote'; exec(`ls ${quote(['-la', '/srv'])}`);", filename: TS },
  ],
  invalid: [
    ...[
      // A runtime piece, a spread, a binding that is not a constant.
      "import path from 'node:path'; function run(d: string) { exec('ls ' + path.join('/srv', d)); }",
      "import path from 'node:path'; function run(parts: string[]) { exec('ls ' + path.join(...parts)); }",
      "import path from 'node:path'; let DIR = '/srv'; exec('ls ' + path.join(DIR, 'x'));",
      // Another `path`: a parameter, another module, a changed one, a sub-namespace.
      "function run(path: Paths) { exec('ls ' + path.join('/srv', 'x')); }",
      "import path from './path'; exec('ls ' + path.join('/srv', 'x'));",
      "const path = require('path'); path.join = other; exec('ls ' + path.join('/srv', 'x'));",
      "const path = require('path'); patch(path); exec('ls ' + path.join('/srv', 'x'));",
      "import path from 'node:path'; exec('ls ' + path.posix.join('/srv', 'x'));",
      "import path from 'node:path'; exec('ls ' + path.resolve('/srv', 'x'));",
    ].map((code) => ({ code, filename: TS, errors: error })),
    // The joined text is read: a wrapper in it makes the next value a program.
    {
      code: `import path from 'node:path'; ${checked("exec(`${path.join('/usr/bin/env', '..', 'sudo')} ${t}`);")}`,
      filename: TS,
      errors: error,
    },
    // Quoting is not a proof: a leading `-` stays an option, and `cmd.exe` does not read it.
    { code: "import { quote } from 'shell-quote'; function run(d: string) { exec(`curl -sS ${quote([d])}`); }", filename: TS, errors: error },
    {
      code: "import { quote } from 'shell-quote'; function run(d: string) { const cmd = `curl -sS ${quote([String(d)])}`; exec(cmd); }",
      filename: TS,
      errors: error,
    },
    { code: `import { quote } from 'shell-quote'; ${checked('exec(`${quote([t])} --version`);')}`, filename: TS, errors: error },
    { code: `import { quote } from 'shell-quote'; ${checked("exec(quote(['sudo', t]));")}`, filename: TS, errors: error },
    // Not the package's `quote`, or not an inline list of words.
    { code: `import { quote } from './quote'; ${checked('exec(`ls ${quote([t])}`);')}`, filename: TS, errors: error },
    { code: `import { quote } from 'shell-quote'; ${checked('exec(`ls ${quote(words)}`);')}`, filename: TS, errors: error },
    { code: `import { quote } from 'shell-quote'; ${checked('exec(`ls ${quote([...words, t])}`);')}`, filename: TS, errors: error },
    {
      code: `const shellQuote = require('shell-quote'); shellQuote.quote = other; ${checked('exec(`ls ${shellQuote.quote([t])}`);')}`,
      filename: TS,
      errors: error,
    },
  ],
});

// `sh -c` args in a nested holder, a `?:` and a spread.
ruleTester.run('no-shell-interpolation: sh -c args in holders, branches and spreads', noShellInterpolationRule, {
  valid: [
    ...[
      "const h = { o: { args: ['-c', 'ls'] } }; spawn('sh', h.o.args);",
      "const args = d ? ['-c', 'ls'] : ['-c', 'pwd']; spawn('sh', args);",
      "spawn('sh', d ? ['-c', 'ls'] : ['./run.sh', d]);",
      "const args = ['-c', 'ls']; spawn('sh', [...args]);",
      "const flags = ['-e']; spawn('sh', [...flags, '-c', 'ls']);",
      // The words after a POSIX shell's command are its `$0`, `$1` ...
      "spawn('sh', ['-c', 'ls', ...more]);",
      // A command that is the first value of a list the rule cannot read, and a program that is not a shell.
      "spawn('sh', ['-c', ...more]);",
      "spawn('node', [...more, '-c', `x ${d}`]);",
      "const script = ['./run.sh']; spawn('sh', [...script, '-c', `x ${d}`]);",
    ].map((body) => ({ code: `function run(d: string, more: string[]) { ${body} }`, filename: TS })),
    ...[
      "const args = d ? ['-c', cmd] : ['-c', 'ls']; spawn('sh', args);",
      "const args = ['-c', cmd]; spawn('sh', [...args]);",
    ].map((body) => ({ code: checkedCmd(body), filename: TS })),
  ],
  invalid: [
    ...[
      "const h = { o: { args: ['-c', `dig ${d}`] } }; spawn('sh', h.o.args);",
      "const h = { o: { args: ['-c', 'ls'] } }; h.o.args[1] = d; spawn('sh', h.o.args);",
      "const args = d ? ['-c', 'ls'] : ['-c', `dig ${d}`]; spawn('sh', args);",
      "spawn('sh', d ? ['-c', `dig ${d}`] : ['-c', 'ls']);",
      "const args = more || ['-c', `dig ${d}`]; spawn('sh', args);",
      "const args = d ? ['-c', 'ls'] : ['-c', 'pwd']; args[1] = d; spawn('sh', args);",
      "const args = d ? ['-c'] : ['-ec']; args.push(`dig ${d}`); spawn('sh', args);",
      "const args = ['-c', `dig ${d}`]; spawn('sh', [...args]);",
      "const args = ['-c', `dig ${d}`]; const all = [...args]; spawn('sh', [...all]);",
      "const flags = ['-e']; spawn('sh', [...flags, '-c', `dig ${d}`]);",
      "spawn('sh', [...more, '-c', `dig ${d}`]);",
      "const args = ['-c', 'ls']; args[1] = d; spawn('sh', [...args]);",
      "const tail = [`dig ${d}`]; spawn('cmd', ['/c', 'echo', ...tail]);",
    ].map((body) => ({ code: `function run(d: string, more: string[]) { ${body} }`, filename: TS, errors: error })),
  ],
});

// A `console` method reached by a name the file never writes out, and text
// that only mentions `console`.
ruleTester.run('no-shell-interpolation: sh -c args logged where console can be reached', noShellInterpolationRule, {
  valid: [
    ...[
      // Text a `console` call prints cannot name anything.
      "const args = ['-c', 'ls']; console.log('console output follows', args); spawn('sh', args);",
      "const args = ['-c', 'ls']; console.error(`console: ${args}`); console.warn('to console ' + d, args); spawn('sh', args);",
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS })),
    // `this` in a method is the instance.
    {
      code: "class Runner { name = 'x'; run() { const args = ['-c', 'ls']; console.log(args, this.name); spawn('sh', args); } }",
      filename: TS,
    },
    { code: "const tools = { run() { const args = ['-c', 'ls']; console.log(args, this); spawn('sh', args); } };", filename: TS },
    { code: "const os = require('os'); function run() { const args = ['-c', 'ls']; console.log(args); spawn('sh', args); }", filename: TS },
    { code: "function run() { const args = ['-c', 'ls']; console.log(args); spawn('sh', args); } module.exports = { run };", filename: TS },
  ],
  invalid: [
    ...[
      "globalThis['con' + 'sole'].log = mutate;",
      "const g = globalThis; g[key].log = mutate;",
      "window[key].log = mutate;",
      "self[key].log = mutate;",
      "global[key].log = mutate;",
      'eval(code);',
      "new Function(code)();",
      'require(name).log = mutate;',
      '(await import(name)).log = mutate;',
      "const load = require; load(name).log = mutate;",
      "module.require(name).log = mutate;",
      "createRequire(import.meta.url)(name).log = mutate;",
      "function loose() { this[key].log = mutate; } loose();",
      "const loose = function () { this[key].log = mutate; }; loose();",
      // Text that is not just printed still counts: a key, a module name, code.
      "const note = 'see the console';",
      "log('console');",
      "tag`console`;",
    ].map((body) => ({
      code: `async function run(d: string, key: string, name: string, code: string) { ${body} const args = ['-c', 'ls']; console.log(args); spawn('sh', args); }`,
      filename: TS,
      errors: error,
    })),
    { code: "this[key].log = mutate; function run() { const args = ['-c', 'ls']; console.log(args); spawn('sh', args); }", filename: TS, errors: error },
  ],
});

/** A NestJS handler whose DTO field `domain` goes into an `sh -c` command. */
const dtoHandler = ({
  imports = "import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common'; import { IsIn, IsOptional, IsString, ValidateIf } from 'class-validator';",
  field = "@IsIn(['a.example.com', 'b.example.com']) domain!: string;",
  dto = (members: string): string => `class DigDto { ${members} }`,
  controller = "@Controller('dns')",
  route = "@Post('dig')",
  param = '@Body(new ValidationPipe()) dto: DigDto',
  body = "const cmd = `dig +short ${dto.domain} A`; spawn('sh', ['-c', cmd]);",
  more = '',
  pre = '',
  post = '',
}: {
  imports?: string;
  field?: string;
  dto?: (members: string) => string;
  controller?: string;
  route?: string;
  param?: string;
  body?: string;
  more?: string;
  pre?: string;
  post?: string;
} = {}): string =>
  `${imports} const LIST = ['a.example.com']; ${pre} ${dto(field)} ${controller} export class DnsController { ${route} dig(${param}) { ${body} } ${more} } ${post}`;

// A request DTO field that class-validator restricts to literals, under a
// ValidationPipe the file puts in place.
ruleTester.run('no-shell-interpolation: validated DTO fields', noShellInterpolationRule, {
  valid: [
    {},
    { body: 'exec(`dig +short ${dto.domain} A`);' },
    { body: 'const { domain } = dto; exec(`dig +short ${domain} A`);' },
    { body: 'const { domain: name } = dto; const relay = name; exec(`dig +short ${relay as string} A`);' },
    { field: "@IsString() @IsIn(['a.example.com']) domain!: string;" },
    { param: '@Body() dto: DigDto', route: "@UsePipes(new ValidationPipe({ whitelist: true, transform: true })) @Post('dig')" },
    { param: '@Body() dto: DigDto', controller: "@UsePipes(ValidationPipe) @Controller('dns')" },
    {
      imports: "import * as common from '@nestjs/common'; import * as validators from 'class-validator';",
      field: "@validators.IsIn(['a.example.com']) domain!: string;",
      controller: "@common.Controller('dns')",
      route: "@common.Post('dig')",
      param: '@common.Body(new common.ValidationPipe()) dto: DigDto',
    },
    // Other uses that only read a field.
    { body: 'log(dto.domain.length, dto.other); this.dns.count(dto.domain); exec(`dig +short ${dto.domain} A`);' },
    // Decorators that only describe the route, a parameter that takes one named value, the class listed in a module.
    { route: "@HttpCode(200) @Header('Cache-Control', 'none') @UseGuards(AuthGuard) @Post('dig')", imports: "import { Body, Controller, Header, HttpCode, Post, UseGuards, ValidationPipe } from '@nestjs/common'; import { IsIn } from 'class-validator';" },
    { param: "@Param('zone') zone: string, @Body(new ValidationPipe()) dto: DigDto, @Query('page', ParsePage) page: number", imports: "import { Body, Controller, Param, Post, Query, ValidationPipe } from '@nestjs/common'; import { IsIn } from 'class-validator';" },
    {
      imports: "import { Body, Controller, Module, Post, ValidationPipe } from '@nestjs/common'; import { IsIn } from 'class-validator';",
      post: '@Module({ controllers: [DnsController], providers: [] }) export class DnsModule {}',
    },
    // The DTO class named again as a type only.
    { post: 'export type Dig = DigDto; export function shape(v: DigDto): DigDto { return v; }' },
    // `Object` methods that hand back no member value, and `Object` as a type.
    { post: 'export const n = Object.keys({ a: 1 }).length; export const f = Object.freeze({ a: 1 }); export const t: Object = {};' },
  ].map((parts) => ({ code: dtoHandler(parts), filename: TS })),
  invalid: [
    // No pipe the file can see, or one with something else beside or after it.
    { param: '@Body() dto: DigDto' },
    { param: '@Body(new ValidationPipe(), new TrimPipe()) dto: DigDto' },
    { route: "@UsePipes(new TrimPipe()) @Post('dig')" },
    { param: "@Body('dig') dto: DigDto" },
    { param: '@Body(new ValidationPipe()) @Extra() dto: DigDto' },
    { param: '@Custom(new ValidationPipe()) dto: DigDto' },
    // Pipe options that switch checks off or change the type that is checked.
    { param: "@Body(new ValidationPipe({ groups: ['admin'] })) dto: DigDto" },
    { param: '@Body(new ValidationPipe({ skipMissingProperties: true })) dto: DigDto' },
    { param: '@Body(new ValidationPipe({ expectedType: OtherDto })) dto: DigDto' },
    { param: '@Body(new ValidationPipe(options)) dto: DigDto' },
    { param: '@Body(new ValidationPipe({ ...options })) dto: DigDto' },
    { param: '@Body(new ValidationPipe({ transform: flag })) dto: DigDto' },
    // A type the pipe does not check as this class.
    { param: '@Body(new ValidationPipe()) dto: Partial<DigDto>' },
    { param: '@Body(new ValidationPipe()) dto: DigDto[]' },
    { param: '@Body(new ValidationPipe()) dto: any' },
    { param: '@Body(new ValidationPipe()) dto: ImportedDto' },
    { param: '@Body(new ValidationPipe()) { domain }: DigDto', body: 'exec(`dig +short ${domain} A`);' },
    { dto: (members) => `class Base {} class DigDto extends Base { ${members} }` },
    { dto: (members) => `let DigDto = class { ${members} };` },
    // Checks that let another value through.
    { field: "@IsIn(['a.example.com'], { each: true }) domain!: string;" },
    { field: "@IsIn(['a.example.com'], { groups: ['admin'] }) domain!: string;" },
    { field: "@ValidateIf((o) => o.strict) @IsIn(['a.example.com']) domain!: string;" },
    { field: "@IsOptional() @IsIn(['a.example.com']) domain!: string;" },
    { field: "@IsString({ groups: ['x'] }) @IsIn(['a.example.com']) domain!: string;" },
    { field: '@IsIn(LIST) domain!: string;' },
    { field: "@IsIn(['a.example.com', other]) domain!: string;" },
    { field: "@IsIn([...LIST, 'a.example.com']) domain!: string;" },
    { field: "@IsIn([]) domain!: string;" },
    { field: '@IsString() domain!: string;' },
    { field: "@IsIn(['a.example.com']) other!: string; domain!: string;" },
    { field: "@IsIn(['a.example.com']) domain!: string; @ValidateIf(() => false) ['domain']!: string;" },
    { field: "@IsIn(['a.example.com']) static domain: string;" },
    // Decorators that are not the packages' own.
    { imports: "import { Body, Controller, Post, ValidationPipe } from '@nestjs/common'; import { IsIn } from './validators';" },
    { imports: "import { Body, Controller, Post } from '@nestjs/common'; import { ValidationPipe } from './pipes'; import { IsIn } from 'class-validator';" },
    {
      imports: "import * as common from '@nestjs/common'; import * as validators from 'class-validator'; validators.IsIn = other;",
      field: "@validators.IsIn(['a.example.com']) domain!: string;",
      controller: "@common.Controller('dns')",
      route: "@common.Post('dig')",
      param: '@common.Body(new common.ValidationPipe()) dto: DigDto',
    },
    // A decorator the rule cannot name may have the method called without the pipes.
    { route: "@OnEvent('dig') @Post('dig')" },
    { route: "@Cron('* * * * *') @Post('dig')" },
    { route: "@Post('dig') @Get('dig')" },
    { controller: "@Injectable() @Controller('dns')" },
    { controller: "@Controller('dns') @Controller('dig')" },
    { dto: (members) => `@Mixin() class DigDto { ${members} }` },
    // The class the pipe reads must exist when the controller is declared.
    { dto: () => '', post: "class DigDto { @IsIn(['a.example.com']) domain!: string; }" },
    // Another parameter that is the request, or the same part of it, is another name for the object.
    { param: '@Body(new ValidationPipe()) dto: DigDto, @Req() req: Request', body: 'req.body.domain = other; exec(`dig +short ${dto.domain} A`);' },
    { param: '@Body(new ValidationPipe()) dto: DigDto, @Body() raw: any', body: 'raw.domain = other; exec(`dig +short ${dto.domain} A`);' },
    { param: '@Body(new ValidationPipe()) dto: DigDto, @Query() query: any' },
    { param: '@Body(new ValidationPipe()) dto: DigDto, @Param(key) id: string' },
    { param: '@Body(new ValidationPipe()) dto: DigDto, extra: unknown' },
    { param: '@Body(new ValidationPipe()) dto: DigDto, ...rest: unknown[]' },
    { body: 'arguments[0].domain = other; exec(`dig +short ${dto.domain} A`);' },
    { body: 'arguments[0] = other; exec(`dig +short ${dto.domain} A`);' },
    // The controller class used some other way, or a member called by a runtime name.
    { post: 'export function again(k: string, v: DigDto) { return new DnsController()[k](v); }' },
    { post: 'export function again(v: DigDto) { for (const f of Object.values(DnsController.prototype)) f(v); }' },
    { post: 'export class Sub extends DnsController { go(k: string, v: DigDto) { return super[k](v); } }' },
    { post: 'export function again(c: DnsController, v: DigDto) { return act(c, v); }' },
    { post: 'export const Alias = DnsController;' },
    { post: 'export function again(c: any, k: string, v: DigDto) { return c[k](v); }' },
    { post: "export function again(c: any, v: DigDto) { return c['di' + 'g'](v); }" },
    { post: 'export function again(c: any, k: string, v: DigDto) { return c?.[k]?.(v); }' },
    // An empty key hands over the whole body.
    { param: "@Body(new ValidationPipe()) dto: DigDto, @Body('') raw: any", body: 'raw.domain = other; exec(`dig +short ${dto.domain} A`);' },
    // A member read by a runtime name, however it is then called.
    { post: 'export function again(c: any, k: string, v: DigDto) { return c[k].call(c, v); }' },
    { post: 'export function again(c: any, k: string, v: DigDto) { const f = c[k]; return f(v); }' },
    { post: 'export function again(c: any, k: string, v: DigDto) { return Reflect.apply(c[k], c, [v]); }' },
    // A member read by a runtime name without bracket syntax.
    { post: 'export function again(c: any, k: string, v: DigDto) { return Reflect.get(c, k)(v); }' },
    { post: 'export function again(c: any, k: string, v: DigDto) { const { [k]: f } = c; return f.call(c, v); }' },
    { post: 'export function again(c: any, v: DigDto) { for (const f of Object.values(c)) f.call(c, v); }' },
    { post: 'export function again(c: any, v: DigDto) { for (const [, f] of Object.entries(c)) f.call(c, v); }' },
    { post: 'export function again(c: any, k: string, v: DigDto) { return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), k).value.call(c, v); }' },
    { post: 'export function again(c: any, v: DigDto) { const O = Object; for (const f of O.values(c)) f.call(c, v); }' },
    { post: 'const { values } = Object; export function again(c: any, v: DigDto) { for (const f of values(c)) f.call(c, v); }' },
    { post: 'export function again(c: any, v: DigDto) { for (const f of globalThis.Object.values(c)) f.call(c, v); }' },
    { post: "export function again(c: any, v: DigDto) { return eval('c.di' + 'g(v)'); }" },
    { post: 'export const pick = (c: any, k: string) => c[k];' },
    // The controller listed anywhere but in a `@Module` decorator of the framework.
    { post: 'const m = { controllers: [DnsController] }; export const C = m.controllers[0];' },
    { post: '@Module({ controllers: [DnsController] }) export class DnsModule {}' },
    { post: '@Module({ providers: [DnsController] }) export class DnsModule {}', imports: "import { Body, Controller, Module, Post, ValidationPipe } from '@nestjs/common'; import { IsIn } from 'class-validator';" },
    { post: 'register({ controllers: [DnsController] });' },
    // The DTO class used as a value.
    { post: 'patch(DigDto);' },
    { post: "Object.defineProperty(DigDto.prototype, 'domain', { get: () => other });" },
    { post: 'export const Alias = DigDto;' },
    { post: 'export class Wide extends DigDto {}' },
    { pre: 'register(() => DigDto);' },
    // Not a handler only the framework calls.
    { controller: '' },
    { route: '' },
    { more: "retry(body: DigDto) { return this.dig(body); }" },
    { more: "retry(body: DigDto, action: string) { return this[action](body); }" },
    { more: "retry(body: DigDto) { const self = this; return self['di' + 'g'](body); }" },
    { more: "retry(body: DigDto) { return this['dig'](body); }" },
    // The object is written, handed on or read by a runtime name before the command.
    { body: 'dto.domain = other; exec(`dig +short ${dto.domain} A`);' },
    { body: 'dto = other; exec(`dig +short ${dto.domain} A`);' },
    { body: 'fill(dto); exec(`dig +short ${dto.domain} A`);' },
    { body: 'const alias = dto; alias.domain = other; exec(`dig +short ${dto.domain} A`);' },
    { body: 'Object.assign(dto, other); exec(`dig +short ${dto.domain} A`);' },
    { body: 'exec(`dig +short ${dto[key]} A`);' },
    { body: 'exec(`dig +short ${dto.other} A`);' },
    { body: 'exec(`dig +short ${dto.domain.trim()} A`);' },
    { body: "const { domain = other } = dto; exec(`dig +short ${domain} A`);" },
    { body: 'let { domain } = dto; domain = other; exec(`dig +short ${domain} A`);' },
    // The text is read: a value after an allowed `sudo` is a program.
    { field: "@IsIn(['sudo', 'ls']) domain!: string;", body: 'exec(`${dto.domain} ${dto.other}`);' },
  ].map((parts) => ({ code: dtoHandler(parts), filename: TS, errors: error })),
});

// A `.then` callback on `Promise.resolve(cmd)` is an exact move only when
// nothing else can call it or give its parameter another value.
ruleTester.run('no-shell-interpolation: then callbacks that can be reached again', noShellInterpolationRule, {
  valid: [
    ...[
      "Promise.resolve(cmd).then(async function (c) { spawn('sh', ['-c', c]); });",
      "Promise.resolve(cmd).then(async (c): Promise<void> => { spawn('sh', ['-c', c]); }); return new Promise((resolve) => resolve(1));",
      "Promise.resolve(cmd)['then'](async (c) => { spawn('sh', ['-c', c]); });",
      "await Promise.all([Promise.reject(1).catch(noop)]); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      // `constructor` declared as a key, and members read by a literal key, reach nothing.
      "class K { constructor() { log(1); } } new K(); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const o = { constructor: 1 }; log(o); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const o = { a: [1] }; log(o['a'][0]); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
    ].map((body) => ({ code: checkedCmd(body).replace('function run(', 'async function run('), filename: TS })),
  ],
  invalid: [
    ...[
      // A named callback can call itself or be handed on.
      "Promise.resolve(cmd).then(async function next(c) { spawn('sh', ['-c', c]); if (e) next(`dig ${e}`); });",
      "Promise.resolve(cmd).then(async function next(c) { spawn('sh', ['-c', c]); if (e) next.call(null, `dig ${e}`); });",
      "Promise.resolve(cmd).then(async function next(c) { spawn('sh', ['-c', c]); later(next); });",
      "Promise.resolve(cmd).then(async function next(c) { exec(c); });",
      // `arguments`, another parameter, a second argument to `then`, a generator.
      "Promise.resolve(cmd).then(async function (c) { arguments[0] = e; spawn('sh', ['-c', c]); });",
      "Promise.resolve(cmd).then(async (c, extra) => { spawn('sh', ['-c', c]); });",
      "Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); }, e);",
      "Promise.resolve(cmd).then(async function* (c) { spawn('sh', ['-c', c]); });",
      "Promise.resolve(cmd)?.then(async (c) => { spawn('sh', ['-c', c]); });",
      "Promise.resolve(cmd, e).then(async (c) => { spawn('sh', ['-c', c]); });",
      // A `Promise` the file changes or can reach some other way.
      "Promise.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "globalThis.Promise = Fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const P = Promise; P.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Object.assign(Promise, { resolve: fake }); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Promise['resolve'] = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Reflect.set(holder, 'Promise', Fake); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "window[key].resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      // A write one member deeper, a member handed on, the constructor reached without its name.
      "Promise.prototype.then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "delete Promise.prototype.then; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Object.defineProperty(Promise.prototype, 'then', { value: fake }); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Object.setPrototypeOf(Promise.prototype, fake); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "patch(Promise.resolve); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const all = Promise.all; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "(async () => {})().constructor.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "(async () => {})()['constructor'].resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Reflect.set(Reflect.getPrototypeOf(Promise.resolve(1)), 'then', fake); Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Promise.resolve(1).__proto__.then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Object.setPrototypeOf(Promise.resolve(cmd), fake);  Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      // The constructor read as a destructuring key, or a key the file does not spell.
      "const { constructor: C } = wait(); C.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const { 'constructor': C } = wait(); C.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const { p: { constructor: C } } = { p: wait() }; C.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "let C; ({ constructor: C } = wait()); C.resolve = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "wait()['__pro' + 'to__'].then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "wait()[`__pro${''}to__`].then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "wait()?.[key].then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const { [key]: p } = wait(); p.then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "Reflect.get(wait(), '__pro' + 'to__').then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
      "const R = Reflect; R.get(wait(), key).then = fake; Promise.resolve(cmd).then(async (c) => { spawn('sh', ['-c', c]); });",
    ].map((body) => ({
      code: checkedCmd(body).replace('function run(d: string) {', 'function run(d: string, e: string, key: string) {'),
      filename: TS,
      errors: error,
    })),
  ],
});

// A list under two or more keys is read from the literals alone: every
// object on the way has one use, and every key is written once and plainly.
ruleTester.run('no-shell-interpolation: sh -c args under several keys', noShellInterpolationRule, {
  valid: [
    ...[
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] } }; spawn('sh', h.o.args);",
      "const inner = { args: ['-c', 'ls'] }; const h = { args: ['-c', cmd], o: inner }; spawn('sh', h.o.args);",
      "const list = ['-c', 'ls']; const h = { args: ['-c', cmd], o: { args: list } }; spawn('sh', h.o.args);",
      "const h = { a: { b: { args: ['-c', 'ls'] } } }; spawn('sh', h.a.b.args);",
    ].map((body) => ({ code: builtCmd(body), filename: TS })),
  ],
  invalid: [
    ...[
      // A write or another use of an object on the way.
      "const base = { args: ['-c', 'ls'] }; const h = { args: ['-c', cmd], o: base }; base.args[1] = cmd; spawn('sh', h.o.args);",
      "const base = { args: ['-c', 'ls'] }; const h = { o: base }; base.args[1] = cmd; spawn('sh', h.o.args);",
      "const base = { args: ['-c', 'ls'] }; const h = { o: base }; base.args = ['-c', cmd]; spawn('sh', h.o.args);",
      "const base = { args: ['-c', 'ls'] }; const h = { o: base }; fill(base); spawn('sh', h.o.args);",
      "const inner = { args: ['-c', 'ls'] }; const h = { args: ['-c', cmd], o: inner }; inner.args = h.args; spawn('sh', h.o.args);",
      "const h = { o: { args: ['-c', 'ls'] } }; h.o.args[1] = cmd; spawn('sh', h.o.args);",
      "const h = { o: { args: ['-c', 'ls'] } }; const g = h; g.o.args[1] = cmd; spawn('sh', h.o.args);",
      "const h = { o: { args: ['-c', 'ls'] } }; fill(h.o); spawn('sh', h.o.args);",
      "const list = ['-c', 'ls']; const h = { o: { args: list } }; list[1] = cmd; spawn('sh', h.o.args);",
      "const h = { o: more }; spawn('sh', h.o.args);",
      // A key that something else in the literal may stand for.
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'], ...more } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { ...more, args: ['-c', 'ls'] } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] }, ...more }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] }, o: { args: ['-c', cmd] } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'], args: ['-c', cmd] } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'], ['args']: ['-c', cmd] } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'], [d]: ['-c', cmd] } }; spawn('sh', h.o.args);",
      "const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'], get args() { return ['-c', cmd]; } } }; spawn('sh', h.o.args);",
      "const h = { o: { args: ['-c', 'ls'] }, o() { return { args: ['-c', cmd] }; } }; spawn('sh', h.o.args);",
      // One key deep, a write through the list's own name reports as it did.
      "const list = ['-c', 'ls']; const h = { args: list }; list[1] = cmd; spawn('sh', h.args);",
    ].map((body) => ({
      code: builtCmd(body).replace('function run(d: string) {', 'function run(d: string, more: any) {'),
      filename: TS,
      errors: error,
    })),
  ],
});

/** A fixed word nested in `depth` conditionals, each with a fixed first branch. */
const nested = (depth: number, leaf: string): string =>
  Array.from({ length: depth }).reduce<string>((inner, _, index) => `(f${index} ? 'ls' : ${inner})`, leaf);

// A write that can only run after the call is not what the call runs; a
// value past the cap is read as it stands; an alias of a runner's parameter.
ruleTester.run('no-shell-interpolation: later writes, the cap and runner aliases', noShellInterpolationRule, {
  valid: [
    ...[
      "let cmd = 'ps -ax'; exec(cmd); cmd = `cat /proc/${d}/stat`;",
      "let cmd = 'ps -ax'; exec(cmd); cmd += d;",
      "let cmd = 'ps -ax'; while (more()) { exec(cmd); } cmd += d;",
      "let cmd = 'ps -ax'; const first = cmd; cmd += d; exec(first);",
      "let cmd = 'ps -ax'; try { exec(cmd); } finally { cmd += d; }",
      `exec(${nested(12, "'pwd'")});`,
    ].map((body) => ({ code: `function run(d: string, cmd0: string) { ${body} }`, filename: TS })),
    { code: 'function run(cmd: string, d: string) { exec(cmd); cmd += d; }', filename: TS },
    { code: "function sh(cmd: string) { let c = cmd; c = 'ls'; return execSync(c); } sh(`git ${x}`);", filename: TS },
  ],
  invalid: [
    // Only the call after the write reports.
    {
      code: "function run(d: string) { let cmd = 'ps -ax'; exec(cmd); cmd = 'cat /proc/stat'; cmd += ';cat /proc/' + d; exec(cmd); }",
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' as const, column: 113 }],
    },
    ...[
      // A loop holds both, a closure uses the binding, a `var`.
      "let cmd = 'ps -ax'; for (const p of d) { exec(cmd); cmd += p; }",
      "let cmd = 'ps -ax'; do { exec(cmd); cmd += d; } while (more());",
      "let cmd = 'ps -ax'; outer: for (;;) { exec(cmd); for (;;) { cmd += d; continue outer; } }",
      "let cmd = 'ps -ax'; const go = () => exec(cmd); cmd += d; go();",
      "let cmd = 'ps -ax'; later(() => { cmd += d; }); exec(cmd); cmd = 'ls';",
      "let cmd = 'ps -ax'; exec(cmd, () => { cmd += d; });",
      "var cmd = 'ps -ax'; exec(cmd); cmd += d;",
      // Past the cap a value that is not fixed text is read as it stands.
      `exec(${nested(9, '`dig ${d}`')});`,
      `exec(${nested(14, '`dig ${d}`')});`,
      `exec(${nested(12, 'd')});`,
    ].map((body) => ({ code: `function run(d: string) { ${body} }`, filename: TS, errors: error })),
    // A `const` alias of the parameter inside a local runner.
    { code: 'function sh(cmd: string) { const c = cmd; return execSync(c); } sh(`git ${x}`);', filename: TS, errors: error },
    { code: 'function sh(cmd: string) { const c = [cmd]; return execSync(c[0]); } sh(`git ${x}`);', filename: TS, errors: error },
    {
      code: 'function sh(cmd: string) { const c = cmd; return execSync(`sudo ${c}`); } sh(`git ${x}`);',
      filename: TS,
      errors: [...error, ...error],
    },
  ],
});

/** A holder with a built command at the top, under `a` and under `1`, and a fixed list under `o`. */
const keyed = (list: string): string =>
  `function run(d: string, k: string) { const K = 'o'; const cmd = \`dig \${d}\`; const h = { args: ['-c', cmd], a: { args: ['-c', cmd] }, 1: { args: ['-c', cmd] }, o: { args: ['-c', 'ls'] } }; spawn('sh', ${list}); }`;

// The reading under several keys is never less strict than the reading it
// replaced, which took the last key of the chain in the top object: every
// path that reading reported still reports, but the one the literals pin.
ruleTester.run('no-shell-interpolation: sh -c args under keys the rule cannot fix', noShellInterpolationRule, {
  valid: [{ code: keyed('h.o.args'), filename: TS }],
  invalid: [
    ...[
      'h[k].args',
      'h[K].args',
      'h[1].args',
      'h[`o`].args',
      "h['o' + ''].args",
      'h[k].o.args',
      'h.o[k]',
      'h.a.args',
      'h.args',
      'h.missing.args',
      'h?.[k]?.args',
      '(h as any)[k].args',
    ].map((list) => ({ code: keyed(list), filename: TS, errors: error })),
    // A key that is not a fixed name under a literal with no list at the top.
    {
      code: "function run(d: string, k: string) { const h = { a: { args: ['-c', `dig ${d}`] }, o: { args: ['-c', 'ls'] } }; spawn('sh', h[k].args); }",
      filename: TS,
      errors: error,
    },
    // A holder that is not a `const` literal is read by the last key of the chain.
    {
      code: "function run(d: string, k: string) { let h = { args: ['-c', `dig ${d}`], o: { args: ['-c', 'ls'] } }; h = { args: ['-c', 'ls'], o: { args: ['-c', 'ls'] } }; spawn('sh', h[k].args); }",
      filename: TS,
      errors: error,
    },
  ],
});

/** A handler that reads `sort` from the query, runs `guard`, then lists with it. */
const sorted = (guard: string): string =>
  `import { exec } from 'node:child_process'; const ORDERS = ['asc', 'desc']; const WORD = /^[a-z]+$/; function forward(v) { return v; } function pick(a, b) { return b; } function h(req) { const sort = String(req.query.sort); ${guard} exec('ls --sort ' + sort); }`;

ruleTester.run('no-shell-interpolation: a check on a value that holds the checked binding', noShellInterpolationRule, {
  valid: [
    { code: sorted(`const relay = sort; if (!ORDERS.includes(relay)) return;`), filename: TS },
    { code: sorted(`if (!ORDERS.includes(forward(sort))) return;`), filename: TS },
    { code: sorted(`const holder = { value: sort }; if (!ORDERS.includes(holder.value)) return;`), filename: TS },
    { code: sorted(`const [picked] = [sort]; if (!ORDERS.includes(picked)) return;`), filename: TS },
    { code: sorted(`const ok = ORDERS.includes(sort); if (!forward(ok)) return;`), filename: TS },
    {
      code: `import { exec } from 'node:child_process'; const ORDERS = ['asc', 'desc']; function h(req) { const sort = String(req.query.sort); const ok = ORDERS.includes(sort); [ok].forEach((relay) => { if (!relay) return; exec('ls --sort ' + sort); }); }`,
      filename: TS,
    },
    { code: `async function h() { exec(await 'ls'); }`, filename: TS },
    { code: `async function h() { exec(await Promise.resolve('ls')); }`, filename: TS },
  ],
  invalid: [
    { code: sorted(`const relay = String(req.query.other); if (!ORDERS.includes(relay)) return;`), filename: TS, errors: [{ messageId: 'shellInterpolation' }] },
    { code: sorted(`if (!ORDERS.includes(pick(sort, 'asc'))) return;`), filename: TS, errors: [{ messageId: 'shellInterpolation' }] },
    { code: sorted(`const holder = { value: sort }; holder.value = 'asc'; if (!ORDERS.includes(holder.value)) return;`), filename: TS, errors: [{ messageId: 'shellInterpolation' }] },
    { code: sorted(`const { missing: picked = 'asc' } = { value: sort }; if (!ORDERS.includes(picked)) return;`), filename: TS, errors: [{ messageId: 'shellInterpolation' }] },
    { code: sorted(`const ok = ORDERS.includes(sort); if (!pick(ok, true)) return;`), filename: TS, errors: [{ messageId: 'shellInterpolation' }] },
    // A `var` read above its initializer is `undefined`, which the word regex accepts.
    {
      code: `import { exec } from 'node:child_process'; const WORD = /^[a-z]+$/; function h(req) { const relay = sort; var sort = String(req.query.sort); if (!WORD.test(relay)) return; exec('ls ' + sort); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: `import { exec } from 'node:child_process'; const ORDERS = ['asc', 'desc']; function h(req) { let sort = String(req.query.sort); const relay = sort; sort = String(req.query.other); if (!ORDERS.includes(relay)) return; exec('ls --sort ' + sort); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: `import { exec } from 'node:child_process'; const ORDERS = ['asc', 'desc']; function h(req) { let sort = String(req.query.sort); const ok = ORDERS.includes(sort); sort = String(req.query.other); [ok].forEach((relay) => { if (!relay) return; exec('ls --sort ' + sort); }); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: `(Object.prototype as any).then = (f: unknown) => f; async function h() { exec(await 'ls'); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    {
      code: `Object.defineProperty(Object.prototype, 'then', { value: (f: unknown) => f }); async function h() { exec(await Promise.resolve('ls')); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
    // The result is read inside a callback without being handed in as its one parameter.
    {
      code: `import { exec } from 'node:child_process'; const ORDERS = ['asc']; function h(req) { const sort = String(req.query.sort); const ok = ORDERS.includes(sort); [1].forEach(async (v, i) => { await 0; if (!ok) return; exec('ls --sort ' + sort); }); }`,
      filename: TS,
      errors: [{ messageId: 'shellInterpolation' }],
    },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("no-shell-interpolation: a value read inside a with body", noShellInterpolationRule, {
  valid: [
    // A const declared inside the body is read as written.
    { code: "const { exec } = require('child_process'); function h(req) { with (req.query) { const BIN = '/usr/bin/git'; exec(`${BIN} status`); } }", ...WITH_SCRIPT },
  ],
  invalid: [
    // A const.
    { code: "const { exec } = require('child_process'); function h(req) { const BIN = '/usr/bin/git'; with (req.query) { exec(`${BIN} status`); } }", ...WITH_SCRIPT, errors: [{ messageId: 'shellInterpolation' }] },
    // A property of a const object.
    { code: "const { exec } = require('child_process'); function h(req) { const C = { bin: 'ls' }; with (req.query) { exec(`${C.bin} -l`); } }", ...WITH_SCRIPT, errors: [{ messageId: 'shellInterpolation' }] },
    // A const regex check.
    { code: "const { exec } = require('child_process'); const RE = /^[a-z]+$/; function h(req, o) { const x = req.query.x; with (o) { if (!RE.test(x)) return; exec(`ls ${x}`); } }", ...WITH_SCRIPT, errors: [{ messageId: 'shellInterpolation' }] },
    // The sink is still found through require.
    { code: "function h(req) { with (req.query) { require('child_process').exec(`ls ${req.query.x}`); } }", ...WITH_SCRIPT, errors: [{ messageId: 'shellInterpolation' }] },
  ],
});

// The rule reads only the linted file. A runner imported from another module is checked once its
// name is in `extraCallees`, matched by name and read by its first argument.
const POWERSHELL = { options: [{ extraCallees: ['powerShell'] }], filename: TS } as const;
const EXEC = { options: [{ extraCallees: ['exec'] }], filename: TS } as const;
const appended = (value: string, list = ''): string =>
  `import * as util from './util'; ${list}export function services(names: string[]) { let command = 'Get-Service -Name Spooler'; names.forEach((name) => { ${value} }); return util.powerShell(command); }`;
const SECOND_ARGUMENT = 'function powerShell(opts: any, cmd: string) { return execSync(cmd, opts); } export const f = (y: string) => powerShell({}, `gci ${y}`);';

// A helper under the name of a `child_process` function that takes its arguments after the options.
const namedSpawn = (params: string, call: string): string =>
  `import { execSync } from 'child_process'; function spawn(${params}) { return execSync(cmd); } export const f = (y: string) => ${call};`;
const SECOND_OF_SPAWN = namedSpawn('o: any, cmd: string', 'spawn({}, `gci ${y}`)');
const THIRD_OF_SPAWN = namedSpawn('a: string, b: string[], cmd: string', "spawn('l', [], `gci ${y}`)");
const SPAWN = { options: [{ extraCallees: ['spawn'] }], filename: TS };
// `fork` is in `child_process` too, but no call is read as it.
const NAMED_FORK = "import { execSync } from 'child_process'; function fork(o: any, cmd: string) { return execSync(cmd, o); } export const f = (y: string) => fork({}, `gci ${y}`);";

ruleTester.run('no-shell-interpolation: runners in another module', noShellInterpolationRule, {
  valid: [
    // The documented limit: without the option an imported helper is not a runner.
    { code: appended('command += `,${name}`;'), filename: TS },
    // Each appended name is one of a literal list.
    { code: appended('if (!SERVICES.includes(name)) return; command += `,${name}`;', "const SERVICES = ['Spooler', 'W32Time']; "), ...POWERSHELL },
    // One command for each checked name.
    {
      code: "import * as util from './util'; export function services(names: string[]) { return names.map((name) => { if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error('bad service name'); return util.powerShell(`Get-Service -Name ${name}`); }); }",
      ...POWERSHELL,
    },
    // A configured name declared here: a checked value, and a wrapper that uses no shell.
    {
      code: 'function powerShell(opts: any, cmd: string) { return execSync(cmd, opts); } export const f = (y: string) => { if (!/^[a-z]+$/.test(y)) return; return powerShell({}, `gci ${y}`); };',
      ...POWERSHELL,
    },
    { code: "function powerShell(bin: string, a: string) { return execFile(bin, [a]); } export const f = (y: string) => powerShell('x', `gci ${y}`);", ...POWERSHELL },
    // Documented limits, not safe code: the command is not the first argument itself, it is joined
    // or concatenated in a form that is not read, or the helper goes by a name that is not matched.
    ...[
      'util.powerShell(o, `gci ${x}`);',
      'util.powerShell({ command: `gci ${x}` });',
      'util.powerShell([`gci ${x}`]);',
      "util['powerShell'](`gci ${x}`);",
      'const ps = util.powerShell; ps(`gci ${x}`);',
      'const { powerShell: ps } = util; ps(`gci ${x}`);',
      'util.powerShell!(`gci ${x}`);',
      'util.powerShell.call(null, `gci ${x}`);',
      'declare const command: string; util.powerShell(command.slice(0, -1));',
      'util.powerShell(`gci ${x}`.trim());',
      "const p = ['gci', x]; util.powerShell(p.join(' '));",
      "const p = ['gci']; p.push(x); util.powerShell(p.join(' '));",
      "const b = 'gci '; util.powerShell(b.concat(x));",
      "util.powerShell(['gci', x].join());",
      "util.powerShell(['gci', ...names].join(' '));",
      "util.powerShell(names.map((n) => `gci ${n}`).join(';'));",
    ].map((use) => ({ code: `import * as util from './util'; ${use}`, ...POWERSHELL })),
    // A helper declared here under the name of a built-in runner is read as that runner without
    // the option, so its later arguments are not read.
    { code: "import { execSync } from 'child_process'; function exec(opts: any, cmd: string) { return execSync(cmd, opts); } export const f = (y: string) => exec({}, `gci ${y}`);", filename: TS },
    // Without the option such a call is read as `spawn` itself, wherever the command is.
    { code: SECOND_OF_SPAWN, filename: TS },
    { code: THIRD_OF_SPAWN, filename: TS },
    // A documented limit: a member called `exec` is read as `RegExp.prototype.exec`.
    { code: "import * as u from './util'; export const f = (x: string) => u.exec(`gci ${x}`);", ...EXEC },
  ],
  invalid: [
    // A helper declared here keeps its local reading when the option names it.
    { code: SECOND_ARGUMENT, filename: TS, errors: error },
    { code: SECOND_ARGUMENT, ...POWERSHELL, errors: error },
    { code: "const powerShell = (o: any, cmd: string) => execSync(cmd, o); export const f = (y: string) => powerShell({}, 'gci ' + y);", ...POWERSHELL, errors: error },
    { code: "import { execSync } from 'child_process'; function exec(opts: any, cmd: string) { return execSync(cmd, opts); } export const f = (y: string) => exec({}, `gci ${y}`);", ...EXEC, errors: error },
    // Any other name keeps the local reading with and without the option.
    { code: NAMED_FORK, filename: TS, errors: error },
    { code: NAMED_FORK, options: [{ extraCallees: ['fork'] }], filename: TS, errors: error },
    // With the option the second argument is read as the args of `spawn`, and a later one as the
    // parameter the helper hands to the shell.
    { code: SECOND_OF_SPAWN, ...SPAWN, errors: error },
    { code: THIRD_OF_SPAWN, ...SPAWN, errors: error },
    // One report for a call, also when both readings fail.
    { code: 'function powerShell(label: string, cmd: string) { return execSync(cmd); } export const f = (y: string) => powerShell(`l ${y}`, `gci ${y}`);', ...POWERSHELL, errors: error },
    { code: appended('command += `,${name}`;'), ...POWERSHELL, errors: error },
    // A helper declared here that passes a later argument on to a call of a configured name. The
    // second is a false alarm that comes with matching by name: `ctx.db.run` uses no shell.
    { code: "import * as util from './util'; function powerShell(o: any, cmd: string) { return util.powerShell(cmd); } export const f = (y: string) => powerShell({}, `gci ${y}`);", ...POWERSHELL, errors: error },
    { code: 'function run(ctx: any, sql: string) { return ctx.db.run(sql); } export const f = (ctx: any, id: string) => run(ctx, `load ${id}`);', options: [{ extraCallees: ['run'] }], filename: TS, errors: error },
    // One report for each command argument.
    { code: 'function powerShell(o: any, a: string, b: string) { execSync(a); execSync(b); } export const f = (y: string) => powerShell({}, `a ${y}`, `b ${y}`);', ...POWERSHELL, errors: [...error, ...error] },
    // Call results that are read as the command.
    ...[
      "util.powerShell(['gci', x].join(' '));",
      "util.powerShell('gci '.concat(x));",
      'util.powerShell(String(`gci ${x}`));',
      'const id = (v: string) => v; util.powerShell(id(`gci ${x}`));',
    ].map((use) => ({ code: `import * as util from './util'; ${use}`, ...POWERSHELL, errors: error })),
    // Removing characters is not read as a check.
    { code: appended("command += `,${name.replace(/[^a-zA-Z0-9 _.\\-@]/g, '')}`;"), ...POWERSHELL, errors: error },
    ...[
      "import { powerShell } from './util'; powerShell(`gci ${x}`);",
      "import { powerShell as ps } from './util'; ps(`gci ${x}`);",
      "const { powerShell: ps } = require('./util'); ps(`gci ${x}`);",
      "const ps = require('./util').powerShell; ps(`gci ${x}`);",
      'class C { run(x: string) { return this.util.powerShell(`gci ${x}`); } }',
      'util?.powerShell(`gci ${x}`);',
    ].map((code) => ({ code, ...POWERSHELL, errors: error })),
    { code: "import { exec } from './util'; export const f = (x: string) => exec(`gci ${x}`);", ...EXEC, errors: error },
  ],
});

// A helper that only this file can call, and every call hands it fixed text.
const HAS = 'function has(tool: string) { execSync(`${tool} --version`); }';
const manyCalls = (count: number): string => Array.from({ length: count }, (_, index) => `has('a${index}');`).join(' ');
const COMMONJS = { filename: 'check.js', languageOptions: { parserOptions: { sourceType: 'commonjs' } } } as const;
const SCRIPT = { filename: 'check.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
const HAS_JS = "const { execSync } = require('child_process'); function has(tool) { execSync(`${tool} --version`); }";
ruleTester.run('no-shell-interpolation: helpers whose callers all pass fixed text', noShellInterpolationRule, {
  valid: [
    ...[
      `${HAS} has('docker'); if (!has('docker-compose')) stop();`,
      // The value as an argument, in a later word, through a `const` and in a nested callback.
      "function log(author: string) { exec(`git log --author ${author}`); } log('ann');",
      "function has(label: string, tool: string) { const cmd = `${tool} --version`; run(() => execSync(cmd)); } has(name, 'docker');",
      "const has = (tool: string) => execSync(tool + ' --version'); has('docker'); has(`git`);",
      "const has = function (tool: string) { execSync(`${tool} --version`); }; has('docker');",
      "function has(tool: string) { spawn('which', [tool], { shell: true }); } has('docker');",
      "function outer() { function has(tool: string) { execSync(`${tool} -v`); } has('docker'); }",
      // The limit counts different texts: a text passed again adds none.
      `${HAS} ${manyCalls(64)} has('a0');`,
      // Fixed text that is not a literal at the call.
      `const BIN = 'docker'; ${HAS} has(BIN); has(BIN + '-compose');`,
      // A name set to fixed text by the statement right before the call.
      `${HAS} async function prepare(path: string) { if (!path) { path = '/usr/bin/chromium'; await has(path); } else { path = await find(); } }`,
      "function has(label: string, tool: string) { execSync(`${tool} -v`); } function prepare(path: string) { path = 'git'; has('x', path); }",
    ].map((code) => ({ code, filename: TS })),
    { code: `${HAS_JS} has('docker'); module.exports = { version: 1 };`, ...COMMONJS },
    // In a classic script only a helper inside a function is out of reach.
    { code: "(function () { function has(tool) { execSync(`${tool} -v`); } has('docker'); })();", ...SCRIPT },
  ],
  invalid: [
    ...[
      // Another module can call it.
      `export ${HAS} has('docker');`,
      `export default ${HAS} has('docker');`,
      `${HAS} has('docker'); export { has };`,
      `${HAS} has('docker'); export { has as check };`,
      `${HAS} has('docker'); export default has;`,
      `${HAS} has('docker'); export = has;`,
      "export const has = (tool: string) => execSync(`${tool} -v`); has('docker');",
      // Used other than by a direct call.
      `${HAS} has('docker'); names.forEach(has);`,
      `${HAS} has('docker'); const check = has;`,
      `${HAS} has('docker'); const checks = { has };`,
      `${HAS} has('docker'); has.call(null, name);`,
      `${HAS} has('docker'); has\`\${name}\`;`,
      `${HAS} has('docker'); has!(name);`,
      "const has = function check(tool: string) { execSync(`${tool} -v`); names.forEach(check); }; has('docker');",
      "const has = (exports.has = (tool: string) => execSync(`${tool} -v`)); has('docker');",
      // One call with a runtime value, a spread or nothing, or no call at all.
      `${HAS} has('docker'); has(name);`,
      `${HAS} has('docker'); has(...names);`,
      "function has(a: string, tool: string) { execSync(`${tool} -v`); } has(...['x', 'y'], 'docker');",
      `${HAS} has('docker'); has();`,
      HAS,
      // The helper or its parameter holds something else.
      "let has = (tool: string) => execSync(`${tool} -v`); has('docker'); has = other;",
      "function has(tool: string) { tool = pick(tool); execSync(`${tool} -v`); } has('docker');",
      'function has(tool: string = pick()) { execSync(`${tool} -v`); } has("docker");',
      'function has({ tool }: Opts) { execSync(`${tool} -v`); } has("docker");',
      'function has(...tool: string[]) { execSync(`${tool} -v`); } has("docker");',
      "function has(this: Host, tool: string) { execSync(`${tool} -v`); } has(name, 'docker');",
      "function has(tool: string) { fill(arguments); execSync(`${tool} -v`); } has('docker');",
      `${HAS} has('docker'); eval(source);`,
      // A name whose text at the call is not the literal written before it.
      `${HAS} function go(path: string) { path = 'git'; path = find(); has(path); }`,
      `${HAS} function go(path: string) { path = 'git'; log(); has(path); }`,
      `${HAS} function go(path: string) { path = 'git'; while (has(path)) { path = find(); } }`,
      `${HAS} function go(path: string) { if (path) { path = 'git'; } has(path); }`,
      `${HAS} function go(path: string) { path += 'git'; has(path); }`,
      `${HAS} function go(path: string, other: string) { other = 'git'; has(path); }`,
      "function has(a: string, tool: string) { execSync(`${tool} -v`); } function go(p: string) { p = 'git'; has((p = find()), p); }",
      // The fixed text is read: `sudo` runs the word after it.
      "function under(tool: string, arg: string) { if (!/^[a-z]+$/.test(arg)) return; exec(`${tool} ${arg}`); } under('sudo', name);",
      `${HAS} has('${'a'.repeat(300)}');`,
      `${HAS} ${manyCalls(65)}`,
      // Only the parameter the callers fix is trusted.
      "function log(tool: string, arg: string) { exec(`${tool} ${arg}`); } log('git', name);",
    ].map((code) => ({ code, filename: TS, errors: error })),
    // A caller that passes built text is reported as well.
    { code: `${HAS} has('docker'); has(\`/opt/\${name}\`);`, filename: TS, errors: [...error, ...error] },
    { code: `${HAS_JS} has('docker'); module.exports = { has };`, ...COMMONJS, errors: error },
    { code: `${HAS_JS} has('docker'); exports.has = has;`, ...COMMONJS, errors: error },
    // Sloppy code: the block's function is a `var` outside the block, too.
    { code: "function go(name) { if (name) { function has(tool) { execSync(`${tool} -v`); } has('docker'); } has(name); }", ...COMMONJS, errors: error },
    // Another script on the page can call a top-level helper.
    { code: `${HAS_JS} has('docker');`, ...SCRIPT, errors: error },
    { code: "const has = (tool) => execSync(`${tool} -v`); has('docker');", ...SCRIPT, errors: error },
    { code: "function has(tool) { with (host) { execSync(`${tool} -v`); } } (function () { has('docker'); })();", ...SCRIPT, errors: error },
  ],
});

// A checked value escaped for a quoted cmdlet parameter.
const EXEC_FILE = "import { execFile } from 'node:child_process';";
const service = (command: string, check = '^[A-Za-z0-9._-]+$', program = "'powershell', ['-NoProfile', '-Command', "): string =>
  `${EXEC_FILE} export function status(name: string) { if (!/${check}/.test(name)) throw new Error('bad'); execFile(${program}\`${command}\`]); }`;
const ESCAPED = '${name.replaceAll("\'", "\'\'")}';
const NO_DASH = '^[a-z][a-z0-9-]*$';
/** The accepted cmdlet call with something after its args, and code before the call. */
const started = (rest: string, before = ''): string =>
  `${EXEC_FILE} export function stop(name: string, given: SpawnOptions) { if (!/^[A-Za-z0-9._-]+$/.test(name)) return; ${before} execFile('pwsh', ['-Command', \`Stop-Service -Name '\${name}'\`], ${rest}); }`;
/** The accepted cmdlet call, started by `callee` as `setup` declares it. */
const startedBy = (setup: string, callee: string): string =>
  `${setup} export function stop(name: string) { if (!/^[A-Za-z0-9._-]+$/.test(name)) return; ${callee}('pwsh', ['-Command', \`Stop-Service -Name '\${name}'\`]); }`;
/** The accepted cmdlet call, with the command held in a variable. */
const held = (declaration: string, after = ''): string =>
  `${EXEC_FILE} export function f(name: string) { if (!/^[A-Za-z0-9._-]+$/.test(name)) return; ${declaration} = \`(Get-Service -Name '\${name}').Status\`; ${after} execFile('pwsh', ['-Command', command]); }`;
ruleTester.run('no-shell-interpolation: a checked value in a quoted cmdlet parameter', noShellInterpolationRule, {
  valid: [
    ...[
      held('const command'),
      held('let command'),
      service(`Get-Service -Name '${ESCAPED}'`),
      service(`(Get-Service -Name '${ESCAPED}').Status`),
      service("Get-Service -Name '${name}'"),
      service("Get-Service -ErrorAction SilentlyContinue -Name '${name}' | Format-List"),
      service("Restart-Service -Force -Name '${name}'", undefined, "'pwsh', ['-c', "),
      // Options that are written in the call and hold no shell, and a callback.
      started('{ timeout: 5000 }, (error) => { done(error); }'),
      started("{ shell: false, 'windowsHide': true }"),
      started('function (error) { done(error); }'),
      // The runner of `child_process`, however the file binds it.
      startedBy("const { execFile } = require('child_process');", 'execFile'),
      startedBy("import { spawn as start } from 'child_process';", 'start'),
      startedBy("import * as cp from 'node:child_process';", 'cp.spawnSync'),
      startedBy("const cp = require('node:child_process');", 'cp.execFileSync'),
      // The replacement alone, wherever the regex proves the value on its own.
      service(`git log ${ESCAPED}`, NO_DASH),
      service("ls ${name.replace(' ', '_')}", NO_DASH, "'sh', ['-c', "),
      `function f(name: string) { if (!/${NO_DASH}/.test(name)) return; exec(\`ls ${ESCAPED}\`); }`,
    ].map((code) => ({ code, filename: TS })),
  ],
  invalid: [
    ...[
      `export function status(name: string) { execFile('powershell', ['-Command', \`Get-Service -Name '${ESCAPED}'\`]); }`,
      service(`Get-Service -Name '${ESCAPED}'`, "^[a-z0-9'-]+$"),
      service(`Get-Service -Name '${ESCAPED}'`, '[a-z0-9-]+'),
      // A search text the regex may admit, or one that is not a literal.
      service("Get-Service -Name '${name.replaceAll('a', other)}'"),
      service("Get-Service -Name '${name.replace('', other)}'"),
      service("Get-Service -Name '${name.replaceAll(quote, other)}'"),
      service("Get-Service -Name '${name.replace(/a/g, other)}'"),
      service("Get-Service -Name '${name.replaceAll('\\u00a0', other)}'", '^[a-z\\u00a0]+$'),
      service("Get-Service -Name '${name.padEnd(\"'\", other)}'"),
      // An allowlist may hold the search text.
      "function f(name: string) { if (!['it;s', 'b'].includes(name)) return; exec(`ls ${name.replaceAll(';', other)}`); }",
      // A value that may start with `-` where it can be an option.
      service("git log '${name}'"),
      service("git log --author '${name}'"),
      service("docker-compose -f '${name}'"),
      service("Start-Process git -ArgumentList '${name}'"),
      service("Invoke-Tool -Name '${name}'"),
      service('Get-Service -Name ${name}'),
      service('Get-Service -Name \\"${name}\\"'),
      service("Get-Service '${name}'"),
      service("Get-Service -Name 'a', '${name}'"),
      service("Get-Service; git log -n '${name}'"),
      service("Get-Service -Name '${name}'; git log '${name}'"),
      service("Get-Service -Name '${name} -Force"),
      service(`Get-Service -Name '${ESCAPED}'`, undefined, "'sh', ['-c', "),
      `function f(name: string) { if (!/^[a-z-]+$/.test(name)) return; exec(\`Get-Service -Name '${ESCAPED}'\`); }`,
      // A shell may start the program, and it removes the single quotes.
      started('{ shell: true }'),
      started('options', 'const options = { shell: true };'),
      started('options', 'const options: SpawnOptions = {}; options.shell = true;'),
      started('given'),
      started('...rest', 'const rest = [{ shell: true }];'),
      started('{ shell: true } as ExecFileOptions'),
      started("{ shell: '/bin/bash' } satisfies object"),
      started("{ ...base, stdio: 'inherit' }", 'const base = { shell: true };'),
      started('{ ...{ shell: true } }'),
      started("{ ['shell']: true }"),
      started('win ? { shell: true } : {}'),
      started('shellOptions()'),
      // A later write can put another program in front, or drop the single quotes.
      held('let command', 'if (remote) { command = `ssh build-host ${command}`; }'),
      held('let command', "command = 'git log ' + command;"),
      held('let command', "command = `powershell -Command '${command}'`;"),
      held('let command', 'command = command.replaceAll("\'", "");'),
      held('let command; command', "[1].forEach(() => { command = 'git log '.concat(command); });"),
      // A function of the same name from elsewhere may start the program with a shell.
      startedBy("import { spawn } from './run-in-shell';", 'spawn'),
      startedBy("import spawn from 'cross-spawn';", 'spawn'),
      startedBy("const cp = require('./child_process');", 'cp.spawn'),
      startedBy("const cp = require('child_process'); cp.spawn = shellSpawn;", 'cp.spawn'),
      startedBy('', 'spawn'),
      startedBy('', 'this.spawn'),
      // PowerShell reads a typographic quote as a single quote, so it ends the text.
      ...['\u2018', '\u2019', '\u201a', '\u201b', '\\u2019', '\u2010-\u2027'].flatMap((quote) => [
        service("Get-Service -Name '${name}'", `^[a-z${quote}:-]+$`),
        service(`Get-Service -Name '${ESCAPED}'`, `^[a-z${quote}:-]+$`),
        service("Get-Service -Name '${name}'", `^[a-z][a-z${quote}:-]*$`),
      ]),
      // A folder in double quotes, and arguments quoted for Windows.
      "function open(dir: string) { spawn('code', [`\"${dir}\"`], { shell: true }); }",
      "export function run(cmd: string, args: string[]) { const win = process.platform === 'win32'; if (win && args.some((a) => /[\"%\\r\\n]/.test(a))) return; spawn(cmd, win ? args.map((a) => `\"${a}\"`) : args, { shell: win }); }",
    ].map((code) => ({ code, filename: TS, errors: error })),
    // A wrapper declared here reports at its own call and where it is called.
    {
      code: startedBy("import * as cp from 'node:child_process'; const spawn = (cmd, args) => cp.spawn(cmd, args, { shell: true });", 'spawn'),
      filename: TS,
      errors: [...error, ...error],
    },
  ],
});
