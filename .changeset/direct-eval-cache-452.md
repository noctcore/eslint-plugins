---
'@noctcore/eslint-plugin-security': patch
---

Scan a file's unresolved `eval` references once per file instead of once per check, so files with many handlers stay near-linear. Reports are unchanged.
