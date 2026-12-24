---
'@noctcore/eslint-plugin-react': minor
---

`no-unguarded-web-storage` moves from `recommended` to `strict`, allows mock folders, and reports only storage writes in Electron code.

Behaviour change: `recommended` no longer turns the rule on. To keep it, add `'noctcore-react/no-unguarded-web-storage': 'error'` to your config, or spread `configs.strict`. `**/testing/mocks/**` and `**/__mocks__/**` join the default `allowIn`. In a file that loads `electron`, or whose nearest `package.json` depends on it, reads, `removeItem` and `clear` are no longer reported, because the user cannot switch storage off in an Electron window. Writes still report. To get the old reports back, set `detectElectron: false`, and set `allowIn` to your own list of test globs. A project that already sets `allowIn` does not get the new mock globs. It moved because the files often do not say where the code runs.

Docs: /rules/react/no-unguarded-web-storage/
