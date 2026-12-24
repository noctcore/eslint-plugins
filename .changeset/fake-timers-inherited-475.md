---
'@noctcore/eslint-plugin-code-quality': minor
---

`fake-timers-must-be-restored` now reports a fake clock only when a later test of the file could inherit it.

Behaviour change: a clock faked for the whole file, or in a `describe` hook or a test that no test on the real clock follows, is no longer reported. In a loop or a `.each` suite every test of the repeated block counts as later. A file with no test, or whose test order cannot be read (concurrent and shuffled tests included), is judged as before. If your runner shuffles tests or shares globals between files, keep the old check with `'noctcore-code-quality/fake-timers-must-be-restored': ['error', { requireRestore: true }]`.

Docs: /rules/code-quality/fake-timers-must-be-restored/
