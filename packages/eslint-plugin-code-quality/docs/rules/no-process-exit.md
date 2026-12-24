# `noctcore-code-quality/no-process-exit`

> `process.exit()` belongs to bootstrap/shutdown and CLIs — not application code.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`process.exit()` kills the whole process immediately, skipping pending I/O, `finally` blocks, and
graceful-shutdown handlers. In request-scoped, service, or renderer code that is a footgun: a single
call can take the entire process down mid-flight. Those layers should `throw` or reject and let the
lifecycle decide how to tear down. The legitimate exit sites are standalone scripts, CLI entrypoints,
and config files.

## What it flags

A `process.exit(...)` call in code that another file runs: a function, a method or a class of a
module, unless the file is an entry point or is covered by `allowIn`. Both the dot form
(`process.exit()`) and the computed form (`process['exit']()`) are caught, so a computed callee
cannot bypass the rule.

```ts bad filename=src/orders/orders.service.ts
export function loadOrder(order?: Order) {
  if (!order) {
    process.exit(1);
  }
  return order;
}
```

```ts good filename=src/orders/orders.service.ts
export function loadOrder(order?: Order) {
  if (!order) {
    throw new Error('order not found');
  }
  return order;
}
```

A handler that a library installs for its host is reported too, because the host loses the chance to
clean up:

```ts bad
export function createServer() {
  process.on('uncaughtException', () => process.exit(1));
}
```

Moving the exit to a CLI entrypoint is the other fix:

```ts good filename=scripts/migrate.ts relocation
export const migrate = () => run().then(() => process.exit(0));
```

## What it does not flag

### Entry files

A file is an entry point when it exports nothing (no `export` other than a type-only one, and no use
of the name `exports`, so a file that reads `pkg.exports` is not one either) and it shows that it starts itself in one of three ways: it has a
shebang, it registers `process.on` or `process.once` while it loads, or it calls a function it
declares while it loads. Every exit in such a file is allowed, also inside its functions.

```ts good
async function main() {
  if (!process.env.QUEUE) {
    process.exit(1);
  }
  await consume(process.env.QUEUE);
}

main();
```

### Exits that run while the module loads

In any file, an exit is allowed when it runs as the file is loaded: in a top-level statement (also
inside a top-level `if`, `try` or loop), in the direct body of a top-level `async` IIFE, and in a
`.then` or `.catch` callback on a call or a dynamic `import()` made there.

```ts good
export const app = createApp();

if (!process.env.PORT) {
  process.exit(1);
}

app.start().catch(() => process.exit(1));
```

### Also quiet

- Files covered by `allowIn`: by default scripts, `bin` and `cli` directories, `cli.ts` and other
  `cli` files, and config files.
- An `exit` method on anything other than `process` (`queue.exit(0)`).
- Setting `process.exitCode`, which lets the process finish its work before it ends.

### Limits

One file cannot show who calls a function, so these are reported even when they are startup or
shutdown code: an exit inside an exported boot function, a shutdown method, a signal handler or a
server `error` listener in a module that exports something or that shows none of the three signs
above. Name such files in `allowIn`, keeping the defaults you want:

```js
'noctcore-code-quality/no-process-exit': ['error', {
  allowIn: ['**/scripts/**', '**/bin/**', '**/cli.ts', '**/src/boot.ts', '**/src/server.ts'],
}]
```

The opposite also holds: a module that exports nothing, is only imported for what it does on load
and calls its own function there is taken for an entry file, and so is a library that exits while it
is imported.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | see below | File-path globs where `process.exit()` is allowed. |

The globs are matched against the file's absolute path and its path relative to the working directory and to the workspace root (the nearest ancestor holding a lockfile, `pnpm-workspace.yaml` or `.git`), so a
repo-relative glob such as `apps/server/**` works like a flat-config `files` glob, and a leading `**/`
(which may match zero leading directories) works from anywhere. Default:

```jsonc
[
  "**/scripts/**",
  "**/bin/**",
  "**/cli/**",
  "**/cli.{ts,js,mjs,cjs,cts,mts}",
  "**/*.config.{ts,js,mjs,cjs,cts,mts}"
]
```

```js
'noctcore-code-quality/no-process-exit': ['error', { allowIn: ['**/scripts/**', '**/*.cli.ts'] }]
```

**In `recommended`:** no. It is in `strict`, because one file does not show who calls a function
that exits, so startup and shutdown code is often reported.

## When not to use it

Standalone CLI projects where every file is legitimately an entrypoint.
