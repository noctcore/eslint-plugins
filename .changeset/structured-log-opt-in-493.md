---
'@noctcore/eslint-plugin-observability': minor
---

`structured-log-arguments` leaves `recommended`: enable it where your logger takes a context object.

Whether a logger has a place for structured fields is a fact about the project that the rule cannot see, and on open-source projects too many of its reports were on loggers that take only a message.

Behaviour change: `recommended` no longer reports a template literal with values in a log message.

Action needed: to keep the check, add `'noctcore-observability/structured-log-arguments': 'error'` to your config. Set `loggers` (default `console`, `logger`, `log`) to the logger names that take a context object, for example `['error', { loggers: ['logger', 'log'] }]`.

Docs: /rules/observability/structured-log-arguments/
