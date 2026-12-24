---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-real-network-in-unit-tests` moved from `recommended` to `strict`, and skips a test file that imports from `msw` or starts its own server.

Behaviour change: `recommended` and the `tests` preset no longer report it; spread `strict`, or set `'noctcore-code-quality/no-real-network-in-unit-tests': 'error'`, to keep it; with the `tests` preset, add it to the entry that has its `files`: `{ ...codeQuality.configs.tests, rules: { ...codeQuality.configs.tests.rules, 'noctcore-code-quality/no-real-network-in-unit-tests': 'error' } }`. Where the rule is on, a real request in a file with an `msw` or `msw/*` import is missed, for example one MSW lets through because `onUnhandledRequest` is not `'error'`. In a file that calls `.listen()` with a written port or Node's `createServer`, a request to a host the rule cannot read is missed too, and no option brings that back; a URL whose text starts with a host other than this machine is still reported. To report the `msw` files again: `'noctcore-code-quality/no-real-network-in-unit-tests': ['error', { mockServerModules: [] }]`.

Docs: /rules/code-quality/no-real-network-in-unit-tests/
