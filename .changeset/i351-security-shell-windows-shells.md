---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` reads PowerShell and more of `cmd.exe`. As the program of `spawn` / `execFile` without a shell option, `powershell` and `pwsh` are read with `-Command` (cut short down to `-c`, with `-` or `/`, in any case; every word after it is command text) and `-CommandWithArgs` (the next word only), and a Windows program is also matched by the last part of a backslash path (`C:\Windows\System32\cmd.exe`). A spread after `cmd /c` or `-Command` is runtime text (`execFileSync('cmd.exe', ['/c', npmPath, ...args])`). Inside a command string, `powershell` and `pwsh` are wrappers, and so is `cmd` once it is given `/c` or `/k`: the words after them run as a command, so no regex proves a value there (``exec(`cmd /c ${tool}`)`` with a regex-checked `tool` is now reported). PowerShell without `-Command` and `-EncodedCommand` are not read.
