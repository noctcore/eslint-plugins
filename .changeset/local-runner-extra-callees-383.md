---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` keeps checking a helper declared in the file when its name is also in `extraCallees`.

Behaviour change: with a helper's name in `extraCallees`, a call that passes built text to that helper after its first argument is reported when the helper hands that parameter on. A helper that hands it to a shell (`powerShell(opts, `gci ${dir}`)` into `execSync(cmd, opts)`) already reports without the option, unless it is named `exec`, `execSync`, `spawn`, `spawnSync`, `execFile` or `execFileSync`, because without the option such a call is read as that function. A helper named `exec` or `execSync` is then newly reported too, and one named `spawn`, `spawnSync`, `execFile` or `execFileSync` only when the command comes after its second argument. A helper that passes it to a call matched by an `extraCallees` name (`util.powerShell(cmd)`, or a harmless `db.run(sql)` when `run` is listed) reports too, although it is silent without the option. `recommended` is unchanged, and a project with no `extraCallees` sees nothing new.

The rule doc now has a section on runners in another module: which names `extraCallees` matches and which shapes it does not cover.

Docs: /rules/security/no-shell-interpolation/
