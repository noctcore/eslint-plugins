---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` no longer reports helpers called only with fixed text, or checked values quoted for a PowerShell cmdlet.

A parameter counts as fixed text when its helper is not exported, every use of the helper's name is a direct call, and every call passes fixed text at that position: `has('docker')` for a helper that runs `${tool} --version`. An export, an alias, a callback use or one call with a runtime value keeps the report.

A value checked with an anchored regex stays checked through `.replace()` or `.replaceAll()` when the search text is a literal the regex cannot admit, such as a quote. In the `-Command` argument of `powershell` or `pwsh`, when the function called comes from `child_process` and the call has no options or writes them as a plain object literal without a shell, a checked value may start with `-` when it fills the single quotes after a parameter of a `Get`, `Test`, `Stop` or `Restart` cmdlet, as in `Get-Service -Name '${name}'`. Its regex must not admit a typographic single quote, which PowerShell reads as the end of the text.

Docs: /rules/security/no-shell-interpolation/
