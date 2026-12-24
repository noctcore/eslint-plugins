---
'@noctcore/eslint-plugin-react': patch
---

`require-effect-cancellation` accepts a token check that drops a stale result.

Behaviour change: an effect is no longer reported when every late state update is behind a check of a ref counter, with no `await` between the check and the update, (`const ticket = ++latest.current`), or is an updater that keeps the previous state unless a member of it equals a `const` bound before the async step. Such a check does not stop an update after unmount. No option restores the old reports. Effects with `[]` are still reported.

Docs: /rules/react/require-effect-cancellation/
