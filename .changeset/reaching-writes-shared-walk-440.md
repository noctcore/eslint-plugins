---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` now shares one reaching-writes walk across all multi-write builder bindings in a function, so many bindings that span a large function no longer cost one walk each. When a long-lived local stretches that shared walk past its step budget, a builder binding is walked again over its own statements and keeps its precision.
