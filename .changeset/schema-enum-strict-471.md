---
'@noctcore/eslint-plugin-contracts': minor
---

`schema-enum-field-consistency` moved from `recommended` to `strict`: it matches fields by name, which mixes up unrelated objects.

Behaviour change: `recommended` no longer reports a `z.string()` field that is an enum elsewhere in the module. Spread `configs.strict`, or set `'noctcore-contracts/schema-enum-field-consistency': 'error'`, to keep it.

Docs: /rules/contracts/schema-enum-field-consistency/
