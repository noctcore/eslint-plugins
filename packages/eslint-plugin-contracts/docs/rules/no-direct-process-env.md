# `noctcore-contracts/no-direct-process-env`

> Read environment variables through a typed, validated config module, never `process.env` directly.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`process.env.X` is `string | undefined`, unvalidated, and reachable from anywhere. A typo or a missing
variable fails silently at the point of use, often deep in a request. Funnelling every read through a
single typed config module makes the environment a validated contract that fails **at boot**, and
gives every consumer real types.

## What it flags

A read of a configured source (default `process.env`), in every position: property read
(`process.env.X`), computed (`process.env[X]`), destructure (`const { X } = process.env`), or the bare
value passed, returned or assigned (`log(process.env)`, `return process.env`). Computed
`process['env']` cannot bypass it. With `sources: ['import.meta.env']` the same applies to
`import.meta.env` and `import.meta['env']`. Operating system variables, lines that only keep the
environment, and the environment of a child process are the exceptions below.

```ts bad reports=3
const isProd = process.env.NODE_ENV === 'production';
const { DATABASE_URL } = process.env;
const env = process['env'];
```

```ts good
import { config } from '@/config';

const isProd = config.isProduction;
```

```ts bad options={"sources":["import.meta.env"]} reports=2
const url = import.meta.env.VITE_API_URL;
const { VITE_SENTRY_DSN } = import.meta.env;
```

```ts good options={"sources":["import.meta.env"]}
import { env } from '@/lib/env';

const url = env.apiUrl;
const isDev = import.meta.env.DEV;
```

## What it does not flag

### Operating system variables

A variable the system sets is not app configuration, so reading it by name is quiet: `HOME`, `USER`,
`LOGNAME`, `SHELL`, `PWD`, `TMPDIR`, any `XDG_` name, and the Windows names `PATH`, `TEMP`, `TMP`,
`USERNAME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`,
`PROGRAMFILES`, `ProgramFiles(x86)`, `SYSTEMROOT`, `WINDIR` and `COMSPEC`. Windows names match in any
casing (`Path`, `LocalAppData`), the others only as written. `NODE_ENV` is never one of them.

The whole `process.env` is also quiet as a parameter default, or as an argument to a function declared
in the same file, when every use of that parameter reads a listed name. A function that uses
`arguments` reports, since that reads a parameter without naming it. So does a call to a function
with a `this` parameter, or to a function declaration that is assigned again. Passed to an imported
function, logged, returned or stored, it reports, since one file cannot tell what is read. So does a
destructuring assignment whose value is used (`all = ({ HOME } = process.env)`).

```ts good
const shell = process.env.SHELL || '/bin/sh';

function cacheDir(env = process.env) {
  return env.XDG_CACHE_HOME || env['LOCALAPPDATA'] || env.HOME;
}
```

```ts bad reports=2
function connect(env = process.env) {
  return open(env.HOME, env.DATABASE_URL);
}

log(process.env);
```

A project that validates one of these names at boot can report it again by passing its own
`systemVariables` list.

### Lines that keep the environment

`delete process.env.X` and an assignment to `process.env.X` change the environment and read no
configuration. An `if` test on a key is quiet when its body deletes that same key, also inside a nested
`if`. A default assignment still reports its test, which is a configuration read.

```ts good
if (process.env.APP_PORT === '') delete process.env.APP_PORT;
process.env.TZ = 'UTC';
```

```ts bad
if (!process.env.API_URL) process.env.API_URL = 'http://localhost';
```

### The environment of a child process

`process.env` passed as the `env` of a call's options, alone or spread into it, is the environment a
child process starts with. No setting is read. A variable read off it for that same object still
reports, and so does an options object built first and passed later. The rule does not look at which
function is called, so `env: process.env` handed to a function that reads settings from it is missed.
With `sources: ['import.meta.env']`, `import.meta.env` passed this way still reports: it is never a
child process environment.

```ts good
spawn('git', args, { env: process.env });
fork(script, [], { env: { ...process.env, FORCE_COLOR: '1' } });
```

```ts bad reports=2
spawn('git', args, { env: { TOKEN: process.env.TOKEN } });
const config = schema.parse(process.env);
```

### Files and sources

- Files matched by the `allowIn` glob allowlist are skipped entirely. The default covers config
  files (`*.config.{ts,js,mjs,cjs,mts,cts}`, and files named `config`, `configs`, `env` or
  `environment`, whether or not they validate anything), tests in every module flavour, and repo
  tooling under `scripts/` and `tools/`: a CLI's environment is its input, and it boots no app whose
  config module it could read through.
- `import.meta.env`, unless `sources` includes it. Under it, Vite's build constants `MODE`, `DEV`,
  `PROD`, `SSR` and `BASE_URL` are never reported (property reads, and destructures that take only
  those keys).
- Other `process` properties (`process.environment`, `process.argv`): only `process.env` itself is
  policed.

```ts good filename=vite.config.ts relocation
const isProd = process.env.NODE_ENV === 'production';
```

```ts good filename=tools/verify/run.ts relocation
const sandboxDir = process.env.VERIFY_DIR;
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `configModule` | `string` | `'@/config'` | Import path of the validated config module, named in the report message. |
| `allowIn` | `string[]` (globs) | `['**/*.config.{ts,js,mjs,cjs,mts,cts}', '**/{config,configs,env,environment}.{ts,js,mjs,cjs,mts,cts}', '**/*.{spec,test}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/scripts/**', '**/tools/**']` | Files permitted to read the policed sources directly. Passing it replaces the default list. |
| `systemVariables` | `string[]` | `['HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'TMPDIR', 'XDG_*', 'PATH', 'TEMP', 'TMP', 'USERNAME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'ProgramFiles(x86)', 'SYSTEMROOT', 'WINDIR', 'COMSPEC']` | Variables `process.env` may be read for. A trailing `*` matches a prefix. Passing it replaces the default list, `[]` turns the exception off. |
| `sources` | `('process.env' \| 'import.meta.env')[]` | `['process.env']` | Environment sources whose reads are reported. Under `import.meta.env`, Vite's build constants are exempt. |
| `allowedFiles` | `string[]` | (none) | Deprecated alias of `allowIn`, kept through 1.x. When both are set, their globs are combined. |

Globs support `*`, `**`, `?`, and `{a,b}` alternation. They are matched against the file's absolute
path and its path relative to the working directory and to the workspace root (the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`), so `apps/server/**` and `**/server/**` both work.

```js
'noctcore-contracts/no-direct-process-env': ['error', {
  configModule: '@acme/config',
  allowIn: ['**/apps/server/**', '**/*.{spec,test}.{ts,tsx}'],
}]
```

## When not to use it

If you have no config seam yet, or intentionally read `process.env` throughout (a small script), leave
this rule off or widen `allowIn`. A Vite client sets `sources: ['import.meta.env']` and lists its
loader module in `allowIn`.
