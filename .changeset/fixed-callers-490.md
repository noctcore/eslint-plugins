---
'@noctcore/eslint-plugin-security': minor
---

`no-shell-interpolation` leaves `recommended`: turn it on where code starts programs with values from outside.

The rule often cannot see where a value comes from. On real projects close to half of its reports with a clear answer were on commands that were safe, such as test helpers and commands built from fixed names. It did find real problems too, so keep it on for code that starts programs with values from users, files or the network.

It also no longer reports helpers called only with fixed text, or checked values quoted for a PowerShell cmdlet.

A parameter counts as fixed text when its helper is not exported, every use of the helper's name is a direct call, and every call passes fixed text at that position: `has('docker')` for a helper that runs `${tool} --version`. An export, an alias, a callback use or one call with a runtime value keeps the report.

A value checked with an anchored regex stays checked through `.replace()` or `.replaceAll()` when the search text is a literal the regex cannot admit, such as a quote. In the `-Command` argument of `powershell` or `pwsh`, when the function called comes from `child_process` and the call has no options or writes them as a plain object literal without a shell, a checked value may start with `-` when it fills the single quotes after a parameter of a `Get`, `Test`, `Stop` or `Restart` cmdlet, as in `Get-Service -Name '${name}'`. Its regex must not admit a typographic single quote, which PowerShell reads as the end of the text, and the command must not come from a variable that is written again.

Behaviour change: `recommended` no longer checks shell commands. With the rule on, a value in such a cmdlet's single quotes now reports when its regex admits a typographic single quote (U+2018, U+2019, U+201A or U+201B), also when the regex refuses a leading `-`.

Action needed: to keep the check, add `'noctcore-security/no-shell-interpolation': 'error'` to the `rules` of your config.

Docs: /rules/security/no-shell-interpolation/
