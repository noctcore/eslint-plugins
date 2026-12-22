---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` keeps checking a helper declared in the file when its name is also in `extraCallees`.

Behaviour change: with a helper's name in `extraCallees`, a call that passes built text to that helper after its first argument (`powerShell(opts, `gci ${dir}`)`) is reported again, as it is without the option. `recommended` is unchanged, and a project with no `extraCallees` sees nothing new.

The rule doc now has a section on runners in another module: which names `extraCallees` matches and which shapes it does not cover.

Docs: /rules/security/no-shell-interpolation/
