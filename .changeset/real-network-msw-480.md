---
'@noctcore/eslint-plugin-code-quality': minor
---

`no-real-network-in-unit-tests` no longer reports `fetch` or an HTTP client in a test file that imports from `msw`.

Behaviour change: a real request in a file with an `msw` or `msw/*` import is missed, for example one MSW lets through because `onUnhandledRequest` is not `'error'`. To report those files again: `'noctcore-code-quality/no-real-network-in-unit-tests': ['error', { mockServerModules: [] }]`.

Docs: /rules/code-quality/no-real-network-in-unit-tests/
