---
'@noctcore/eslint-plugin-contracts': minor
---

`no-direct-process-env` allows system variables, writes and `delete`s, a child process `env`, and files named `config`, `configs`, `env` or `environment`.

Behaviour change: reading `HOME`, `PATH`, `SHELL`, `APPDATA`, an `XDG_` name and the other system variables by name is quiet, and so is `process.env` handed to a function of the same file that reads only those. `delete process.env.X`, an assignment to it, and an `if` test whose body deletes that key are quiet. `**/{config,configs,env,environment}.{ts,js,mjs,cjs,mts,cts}` joined the default `allowIn`. `process.env` passed as the `env` of a call's options, alone or spread into it, is quiet. `systemVariables: []` reports the system variables again, and passing your own `allowIn` leaves those files out. Writes, deletes and a child process `env` have no option.

Docs: /rules/contracts/no-direct-process-env/

The new `systemVariables` option replaces the default list of names. `NODE_ENV` is never treated as a system variable.
