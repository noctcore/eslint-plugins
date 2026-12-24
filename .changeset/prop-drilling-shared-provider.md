---
'@noctcore/eslint-plugin-react': patch
---

`no-prop-drilling` no longer counts a prop that a second child also needs, or props that configure a `*Provider`.

Behaviour change: a prop now counts only when all of its reads go to one child name, and a child whose name ends in `Provider` is not reported. No option restores the old reports. Projects see no new errors.

Docs: /rules/react/no-prop-drilling/
