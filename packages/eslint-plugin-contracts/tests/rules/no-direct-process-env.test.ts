import { ruleTester, workspacePath } from "@noctcore/eslint-test-utils";
import { expect, it } from "vitest";

import { noDirectProcessEnvRule } from "../../src/rules/no-direct-process-env";

const component = "apps/web/src/components/Header.tsx";
const viteOptions = [{ sources: ["import.meta.env"] }] as const;
const options = [
  { allowedFiles: ["**/apps/server/**", "**/*.{spec,test}.{ts,tsx}"] },
] as const;

ruleTester.run("no-direct-process-env", noDirectProcessEnvRule, {
  valid: [
    // A repo-relative glob matches the absolute filename ESLint passes, read
    // relative to the workspace root (or the working directory).
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: workspacePath("apps", "server", "src", "env.ts"),
      options: [{ allowedFiles: ["apps/server/**"] }],
    },
    // The same exemption under the standard `allowIn` name (`allowedFiles` is its deprecated alias).
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: workspacePath("apps", "server", "src", "env.ts"),
      options: [{ allowIn: ["apps/server/**"] }],
    },
    {
      code: "const port = config.get('PORT');",
      filename: "apps/web/src/lib/runtime.ts",
      options,
    },
    // Allowlisted server file may read process.env directly.
    {
      code: "const name = process.env.SERVICE_NAME ?? 'server';",
      filename: "apps/server/src/main.ts",
      options,
    },
    // Allowlisted test file may stub env.
    {
      code: "process.env.NODE_ENV = 'production';",
      filename: "apps/web/src/lib/runtime.test.ts",
      options,
    },
    // `process.environment` is a different property, not policed.
    {
      code: "const local = process.environment;",
      filename: "apps/web/src/lib/runtime.ts",
      options,
    },
    // Default allowlist covers config files.
    {
      code: "const v = process.env.NODE_ENV;",
      filename: "vite.config.ts",
    },
    // ...in every module flavour, tests written in plain JavaScript, and repo tooling.
    { code: "const v = process.env.NODE_ENV;", filename: "vite.config.mts" },
    {
      code: "const v = process.env.NODE_ENV;",
      filename: "/repo/apps/web/vitest.config.cts",
    },
    {
      code: "process.env.TZ = 'UTC';",
      filename: "/repo/packages/cli/src/a.test.js",
    },
    { code: "process.env.TZ = 'UTC';", filename: "src/a.spec.mjs" },
    {
      code: "const dir = process.env.VERIFY_DIR;",
      filename: "/repo/tools/verify/run.ts",
    },
    {
      code: "const token = process.env.GITHUB_TOKEN;",
      filename: "scripts/release.mjs",
    },
    // Default sources leave import.meta.env alone.
    { code: "const url = import.meta.env.VITE_API_URL;", filename: component },
    // With only import.meta.env configured, process.env is not policed.
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: component,
      options: viteOptions,
    },
    {
      code: "const url = import.meta.env.VITE_API_URL;",
      filename: "apps/web/src/lib/env.ts",
      options: [
        { sources: ["import.meta.env"], allowIn: ["**/src/lib/env.ts"] },
      ],
    },
    // Vite build constants are not user configuration.
    ...[
      "const mode = import.meta.env.MODE;",
      "if (import.meta.env.DEV) {}",
      "const p = import.meta.env.PROD;",
      "const s = import.meta.env.SSR;",
      "const base = import.meta.env.BASE_URL;",
      "const d = import.meta.env['DEV'];",
      "const { DEV, MODE } = import.meta.env;",
      "let dev; ({ DEV: dev } = import.meta.env);",
    ].map((code) => ({ code, filename: component, options: viteOptions })),
    // Operating system variables, and lines that keep the environment itself.
    ...[
      "const shell = process.env.SHELL || '/bin/sh';",
      "const home = process.env['HOME'];",
      "const data = process.env.LocalAppData;",
      "const dir = process.env['ProgramFiles(x86)'];",
      "const path = process.env.Path;",
      "const cache = process.env.XDG_CACHE_HOME || fallback;",
      "const { HOME, SHELL: shell } = process.env;",
      "function cacheDir(env = process.env) { return env.XDG_CACHE_HOME || env['HOME']; }",
      "const cacheDir = (env = process.env) => { const { LOCALAPPDATA } = env; return LOCALAPPDATA; };",
      "function find(env) { return env.LOCALAPPDATA ?? env.ProgramFiles; } find(process.env);",
      "export const find = (name, { APPDATA }) => APPDATA + name; find('a', process.env);",
      "delete process.env.DISPLAY_BACKEND;",
      "delete process.env[name];",
      "process.env.APP_MODE = 'test';",
      "process.env = saved;",
      "if (process.env.APP_PORT === '') delete process.env.APP_PORT;",
      "if (process.env.APP_BACKEND !== saved) { delete process.env.APP_BACKEND; }",
      "if (process.env.APP_BACKEND !== saved) { if (saved === undefined) { delete process.env.APP_BACKEND; } else { process.env.APP_BACKEND = saved; } }",
      "if (process.env.APP_PORT !== undefined && !process.env.APP_PORT) delete process.env['APP_PORT'];",
    ].map((code) => ({ code, filename: component })),
    // A plain `config.ts` is a config module.
    { code: 'const port = process.env.PORT;', filename: '/repo/src/config.ts' },
    { code: 'const port = process.env.PORT;', filename: 'config.mjs' },
    // The environment of a child process, alone or spread into it.
    ...[
      "spawn('git', args, { env: process.env });",
      "fork(file, [], { cwd, env: { ...process.env, FORCE_COLOR: '1' } });",
      "new Worker(file, { env: process.env });",
      "spawn('a', [], { env: process.env as NodeJS.ProcessEnv });",
      "spawn('a', [], { env: { ...(process.env as any), A: '1' } });",
      "spawn('a', [], { env: process.env satisfies X });",
      "spawn('a', [], { env: process.env } as SpawnOptions);",
    ].map((code) => ({ code, filename: component })),
    // Other names of the module that owns the environment.
    ...['/repo/src/configs.ts', '/repo/src/env.ts', 'environment.mjs'].map((filename) => ({
      code: 'const port = process.env.PORT;',
      filename,
    })),
    // The list is an option; a trailing `*` matches a prefix.
    { code: 'const v = process.env.CI_JOB;', filename: component, options: [{ systemVariables: ['CI_*'] }] },
  ],
  invalid: [
    // A repo-relative glob matches the absolute filename ESLint passes, read
    // relative to the workspace root (or the working directory).
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: workspacePath("apps", "web", "src", "env.ts"),
      options: [{ allowedFiles: ["apps/server/**"] }],
      errors: [{ messageId: "directProcessEnv" }],
    },
    // Application code next to the allowlisted shapes is still checked.
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: "/repo/apps/api/src/toolsService.ts",
      errors: [{ messageId: "directProcessEnv" }],
    },
    {
      code: "const url = process.env.DATABASE_URL;",
      filename: "/repo/apps/api/src/config.service.ts",
      errors: [
        {
          messageId: "directProcessEnv",
          data: { configModule: "@/config", source: "process.env" },
        },
      ],
    },
    {
      code: "const isProd = process.env.NODE_ENV === 'production';",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    {
      code: "const { DATABASE_URL } = process.env;",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    {
      code: "const v = process.env['CORS_ORIGINS'];",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    // `process.env` passed as a value (argument) must be flagged too.
    {
      code: "log(process.env);",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    // `process.env` returned from a function must be flagged.
    {
      code: "function getEnv() { return process.env; }",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    // `process.env` assigned directly (no destructure) must be flagged.
    {
      code: "const env = process.env;",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    // Computed access `process['env']` must not bypass the rule.
    {
      code: "const env = process['env'];",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    // Computed access followed by a property read is still flagged.
    {
      code: "const v = process['env'].NODE_ENV;",
      filename: "apps/web/src/lib/runtime.ts",
      options,
      errors: [{ messageId: "directProcessEnv" }],
    },
    ...[
      "const url = import.meta.env.VITE_API_URL;",
      "const env = import.meta['env'];",
      "const { VITE_X } = import.meta.env;",
      "log(import.meta.env);",
      "const { DEV, VITE_X } = import.meta.env;",
      "const { DEV, ...rest } = import.meta.env;",
      "const n = import.meta.env.NODE_ENV;",
    ].map((code) => ({
      code,
      filename: component,
      options: viteOptions,
      errors: [{ messageId: "directProcessEnv" as const }],
    })),
    // The build constant exemption applies to import.meta.env only.
    {
      code: "const m = process.env.MODE;",
      filename: component,
      errors: [{ messageId: "directProcessEnv" }],
    },
    {
      code: "const a = process.env.A; const b = import.meta.env.VITE_B;",
      filename: component,
      options: [{ sources: ["process.env", "import.meta.env"] }],
      errors: [
        {
          messageId: "directProcessEnv",
          data: { configModule: "@/config", source: "process.env" },
        },
        {
          messageId: "directProcessEnv",
          data: { configModule: "@/config", source: "import.meta.env" },
        },
      ],
    },
    {
      code: "const url = import.meta.env.VITE_API_URL;",
      filename: component,
      options: [{ configModule: "@acme/config", sources: ["import.meta.env"] }],
      errors: [
        {
          messageId: "directProcessEnv",
          data: { configModule: "@acme/config", source: "import.meta.env" },
        },
      ],
    },
    // Everything else still reads configuration.
    ...[
      "const env = process.env; log(env.HOME);",
      "log(process.env);",
      "function getEnv() { return process.env; }",
      "import { run } from './run'; run(process.env);",
      "function find(env) { return env.HOME + env.API_URL; } find(process.env);",
      "function find(env) { return spawn(env); } find(process.env);",
      "function find(env) { env = other; return env.HOME; } find(process.env);",
      "function find(a, env) { return env.HOME; } find(...args, process.env);",
      "function find(env = process.env) { return env[name]; }",
      "const { HOME, ...rest } = process.env;",
      "const { HOME, API_URL } = process.env;",
      "const v = process.env[name];",
      "const node = process.env.NODE_ENV;",
      "const v = process.env.shell;",
      "function walk(dir) { walk(dir); return dir.HOME; } walk(process.env);",
      "if (!process.env.APP_URL) process.env.APP_URL = 'value';",
      "if (process.env.APP_A) { delete process.env.APP_B; }",
      "if (process.env.APP_A) { use(process.env.APP_A); delete process.env.APP_A; }",
      "if (process.env.APP_A) { later(() => { delete process.env.APP_A; }); }",
      "if (check(process.env.APP_A)) delete process.env.APP_A;",
      "if (process.env.APP_A) use(); else delete process.env.APP_A;",
      "process.env.APP_A ||= 'value';",
    ].map((code) => ({
      code,
      filename: component,
      errors: [{ messageId: 'directProcessEnv' as const }],
    })),
    // Passing the option replaces the list, and `NODE_ENV` is never a system variable.
    {
      code: 'const s = process.env.SHELL;',
      filename: component,
      options: [{ systemVariables: [] }],
      errors: [{ messageId: 'directProcessEnv' }],
    },
    {
      code: 'const n = process.env.NODE_ENV;',
      filename: component,
      options: [{ systemVariables: ['NODE_ENV', 'NODE_*'] }],
      errors: [{ messageId: 'directProcessEnv' }],
    },
    // Not the environment of a call: another key, a value read off it, or an object that is not an argument.
    ...[
      'createServer({ settings: process.env });',
      'spawn(cmd, args, { env: process.env.CHILD_ENV });',
      'const options = { env: process.env };',
      'spawn(cmd, args, { env: wrap(...[process.env]) });',
      'parse(process.env);',
    ].map((code) => ({ code, filename: component, errors: [{ messageId: 'directProcessEnv' as const }] })),
    {
      code: 'const port = process.env.PORT;',
      filename: '/repo/src/env-loader.ts',
      errors: [{ messageId: 'directProcessEnv' }],
    },
    // `import.meta.env` is the bundler's object, never the environment of a child process.
    ...['createApp({ env: import.meta.env });', 'createApp({ env: { ...import.meta.env } });'].map((code) => ({
      code,
      filename: component,
      options: [{ sources: ['import.meta.env' as const] }],
      errors: [{ messageId: 'directProcessEnv' as const }],
    })),
    // A parameter that nothing names can still be read through `arguments`.
    ...[
      'function read(vars) { return arguments[0].SECRET; } read(process.env);',
      'function read(vars = process.env) { return use(...arguments); }',
      'function read(vars) { vars.HOME; return arguments[0].SECRET; } read(process.env);',
      'const read = function read(vars) { vars.HOME; return () => arguments[0]; }; read(process.env);',
      'function read({ HOME }) { return arguments[0].SECRET; } read(process.env);',
      'function read({ HOME } = process.env) { return arguments[0].SECRET; }',
      // The call reaches the value assigned later, not the declared body.
      'function read(vars) { return vars.HOME; } read = other; read(process.env);',
      // A destructuring assignment evaluates to the whole object.
      'let HOME; const all = ({ HOME } = process.env); use(all.SECRET);',
      'let HOME; use(({ HOME } = process.env));',
    ].map((code) => ({ code, filename: component, errors: [{ messageId: 'directProcessEnv' as const }] })),
    // A TypeScript `this` parameter takes no argument.
    ...[
      'function load(this: void, vars: Vars) { return vars.SECRET; } load(process.env);',
      'const load = function (this: Db, vars: Vars) { return vars.SECRET; }; load(process.env);',
    ].map((code) => ({ code, filename: '/repo/src/load.ts', errors: [{ messageId: 'directProcessEnv' as const }] })),
    // `allowIn` still replaces the default list.
    {
      code: 'const port = process.env.PORT;',
      filename: '/repo/src/config.ts',
      options: [{ allowIn: ['**/env.ts'] }],
      errors: [{ messageId: 'directProcessEnv' }],
    },
  ],
});

it("names the source read in the report message", () => {
  const message = noDirectProcessEnvRule.meta.messages.directProcessEnv;
  expect(message).toContain("{{source}}");
  expect(message).toContain("{{configModule}}");
  expect(message).not.toContain("`process.env`");
});
