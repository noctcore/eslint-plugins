---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` reads more shapes of the args of a shell program (`spawn('sh', args)`): a holder under several fixed keys (`h.o.args`), each branch of a `?:`, `||`, `&&` or `??` (`const args = fast ? ['-c', a] : ['-c', `dig ${d}`]`), and a spread of an array literal or of a binding that holds one (`spawn('sh', [...args])`), which is read in place. A spread the rule cannot read may hold options, so the words after it are still read (`[...flags, '-c', cmd]`). These are new reports.

One report goes away: for a holder with the same key at two depths, `const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] } }; spawn('sh', h.o.args)`, the rule read the outer `args` and reported; it now reads the list the call names.

`Number(x)` in an `sh -c` command is reported, as it is under `exec`: a number can be negative, and a leading `-` is an option.
