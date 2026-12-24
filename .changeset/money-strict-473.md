---
'@noctcore/eslint-plugin-contracts': minor
---

`money-must-be-decimal` moved from `recommended` to `strict`, and skips whole-number fields and totals that are not money.

Behaviour change: `recommended` no longer reports money typed as `number`, because nothing in one file tells an amount in whole cents from a decimal amount. Spread `strict`, or set `'noctcore-contracts/money-must-be-decimal': 'error'`, to keep it.

Docs: /rules/contracts/money-must-be-decimal/

Where the rule is on, it now skips `z.number().int()`, `@IsInt()`, the names `amount_paid`, `amount_total`, `amount_off` and `unit_amount`, totals of usage, height, time, conflicts, count or size, and a `total` with no clearly money field beside it. Setting `minorUnitPatterns` replaces the default names.
