# `noctcore-observability/structured-log-arguments`

> Pass dynamic values in a structured context object, not interpolated into the log message string.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

It is opt-in because whether your logger takes a context object is a fact about your project that the
rule cannot see. Turn it on when it does:

```js
'noctcore-observability/structured-log-arguments': 'error',
```

## Why

Dynamic values baked into a log **message** string are unqueryable. When you write

```ts bad
logger.info(`processing task ${taskId} for ${userId}`);
```

a log aggregator stores one opaque line of free text — it cannot index, filter, group, or alert on
`taskId` or `userId`, because they are fused into the message. The value belongs in a structured
context object, where each field stays a first-class, queryable attribute:

```ts good
logger.info('processing task', { taskId, userId });
```

## What it flags

A logger call (`<logger>.<method>(...)`, where `<method>` is one of the configured `methods` and
`<logger>` is a configured logger name) that receives a **template literal with expressions** as a
**direct** positional argument.

```ts bad
// dynamic values interpolated into the message
logger.error(`failed: ${err.code}`);
```

```ts good
// static message + structured context
logger.error('request failed', { code: err.code });
```

Matched purely structurally (no type information). Both `logger.info(...)` and a logger held on a
namespace or `this` (`this.logger.info(...)`, `app.log.warn(...)`) are recognised.

## What it does not flag

Only **direct** arguments are inspected. A template literal nested inside a context object is building
a value, not the message, and is never flagged:

```ts good
// the template builds a URL field, not the message
logger.info('fetching', { url: `${base}/tasks` });
```

A template with **no** expressions carries no dynamic value and is ignored
(`logger.info(\`ready\`)`).

A call whose method is not in `methods` is not a logger call. The default covers `console.log`, Nest's
`log` / `verbose` / `fatal` and pino's `trace` / `fatal`; narrow it to leave, say, `console.log` in
scripts alone.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `loggers` | `string[]` | `['console', 'logger', 'log']` | Logger object names to scan. |
| `methods` | `string[]` | `['info', 'warn', 'error', 'debug', 'log', 'trace', 'fatal', 'verbose']` | Method names that make a call on a logger a log call. |

`loggers` replaces the default list, so name every logger you want checked. Leaving `console` out
keeps plain console messages quiet:

```js
'noctcore-observability/structured-log-arguments': ['error', {
  loggers: ['logger', 'log', 'pino'],
  methods: ['info', 'warn', 'error', 'debug', 'fatal'],
}]
```

## When not to use it

A logger that takes only a formatted string (no structured-context argument) cannot satisfy this rule,
and the rule cannot detect that: it picks a logger by its name and never reads what the logger
accepts. Leave the rule off for such a codebase, or leave that logger's name out of `loggers`. The
same goes for `console` warnings written as advice to a developer, which the rule reads as log
lines.
