---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-real-network-in-unit-tests` no longer reports requests in a test file that imports from `msw` or starts a server of its own.

Behaviour change: a real request in a file with an `msw` or `msw/*` import is missed, for example one MSW lets through because `onUnhandledRequest` is not `'error'`. In a file that calls `.listen()` or Node's `createServer`, a request to a host the rule cannot read is missed too, and no option brings that back; a URL written with a host other than this machine is still reported. To report the `msw` files again: `'noctcore-code-quality/no-real-network-in-unit-tests': ['error', { mockServerModules: [] }]`.

Docs: /rules/code-quality/no-real-network-in-unit-tests/
