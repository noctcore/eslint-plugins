---
'@noctcore/eslint-plugin-contracts': minor
---

`no-direct-process-env` no longer reports operating system variables, writes and `delete`s of a variable, or files named `config.ts`.

Behaviour change: reading `HOME`, `PATH`, `SHELL`, `APPDATA`, an `XDG_` name and the other system variables by name is quiet, and so is `process.env` handed to a function of the same file that reads only those. `delete process.env.X`, an assignment to it, and an `if` test whose body deletes that key are quiet. `**/config.{ts,js,mjs,cjs,mts,cts}` joined the default `allowIn`. `systemVariables: []` reports the system variables again, and passing your own `allowIn` leaves the `config` files out. Writes and deletes have no option.

Docs: /rules/contracts/no-direct-process-env/

The new `systemVariables` option replaces the default list of names. `NODE_ENV` is never treated as a system variable.
