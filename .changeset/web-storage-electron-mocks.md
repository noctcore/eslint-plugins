---
'@noctcore/eslint-plugin-react': minor
---

`no-unguarded-web-storage` allows mock folders by default, and reports only storage writes in Electron code.

Behaviour change: `**/testing/mocks/**` and `**/__mocks__/**` join the default `allowIn`. In a file that loads `electron`, or under a `package.json` (up to the workspace root) that depends on it, reads, `removeItem` and `clear` are no longer reported, because the user cannot switch storage off in an Electron window. `setItem` and assignments to a member still report. To get the old reports back, set `detectElectron: false`, and set `allowIn` to your own list of test globs. A project that already sets `allowIn` does not get the new mock globs.

Docs: /rules/react/no-unguarded-web-storage/
