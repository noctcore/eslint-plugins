---
'@noctcore/eslint-plugin-react': minor
---

Add `empty-state-requires-error-gate` and `zustand-require-selector`, two opt-in rules for state handling.

`empty-state-requires-error-gate` flags an `isEmpty` (or an `'empty'` status branch) derived from `isLoading` or `isPending` that reads no error flag and no `data !== undefined` check, so a failed first load cannot render as an empty list; an `isEmpty` with no loading flag is left alone, and the `errorFlags` option adds names to the built-in error flags. `zustand-require-selector` flags a zustand store hook called with no selector, whether it is bound to `create` in the same file or matches `storeHookPattern` (default `^use[A-Z]\w*Store$`); `getState()`, `subscribe()` and the hooks in `allowHooks` stay clean.

Behaviour change: none for a project that spreads `recommended` or `strict` as they are, because both rules are left out of the presets.

Action needed: enable either rule by name in your config.

Docs: /rules/react/empty-state-requires-error-gate/
