---
'@noctcore/eslint-plugin-react': minor
---

`context-value-must-be-memoized` moves from `recommended` to `strict` and reports only providers that render content from outside.

Behaviour change: `recommended` no longer turns the rule on. To keep it, add `'noctcore-react/context-value-must-be-memoized': 'error'` to your config, or spread `configs.strict`. The rule also stays quiet when everything under the provider is created in the same render, and skips test files through the new `allowIn` option (`allowIn: []` checks them again). It moved because one file cannot show how often the parents render a provider.

Docs: /rules/react/context-value-must-be-memoized/
