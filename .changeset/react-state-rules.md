---
'@noctcore/eslint-plugin-react': minor
---

Add `empty-state-requires-error-gate` and `zustand-require-selector`, two opt-in rules for state handling.

`empty-state-requires-error-gate` flags an `isEmpty` (or an `'empty'` status branch) derived from `isLoading` or `isPending` unless it is gated where it works: a negated error flag or `data !== undefined` in the `&&` chain, or an error test before the `'empty'` branch of a status ternary; an error flag inside an `||` does not count, and the `errorFlags` option adds names to the built-in error flags. `zustand-require-selector` flags a zustand store hook called with no selector, whether it resolves to a `create` in the same file or matches `storeHookPattern` (default `^use[A-Z]\w*Store$`); the vanilla `useStore(store)` and `useStoreWithEqualityFn(api)` are flagged too. It leaves alone `getState()` and `subscribe()`, a hook the file binds to something else (such as Redux Toolkit's `useStore.withTypes()` in the file that defines it), a hook imported from a package other than zustand (list such specifiers in `storeModules` to check them), and the hooks in `allowHooks`; `./`, `../`, `@/`, `~/` and `#` imports still match by name. Its docs are at /rules/react/zustand-require-selector/.

Behaviour change: none for a project that spreads `recommended` or `strict` as they are, because both rules are left out of the presets.

Action needed: enable either rule by name in your config.

Docs: /rules/react/empty-state-requires-error-gate/
