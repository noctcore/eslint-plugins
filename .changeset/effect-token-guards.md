---
'@noctcore/eslint-plugin-react': patch
---

`require-effect-cancellation` accepts a token check that drops a stale result.

Behaviour change: an effect is no longer reported when every late state update is behind a check of a `useRef` counter (`const ticket = ++latest.current`) with no `await` between the check and the update, or is an updater that keeps the previous state unless a member of it equals a `const` bound before the async step. The counter has to be bumped by every run of the effect, before any early return. Such a check does not stop an update after unmount, and updates made by a function declared outside the effect are not checked. No option restores the old reports. An update in the effect body itself, or before the first `await` of a function called on the spot, is not late. Late updates in effects with `[]` and no such check are still reported.

Docs: /rules/react/require-effect-cancellation/
