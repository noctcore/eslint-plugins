---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` shares one reaching-writes walk across the multi-write builder bindings of a function.

Many bindings that span a large function no longer cost one walk each. When a long-lived local stretches the shared walk past its step budget, a builder binding is walked again over its own statements and keeps its precision.
