---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` reads more shapes of the args of a shell program (`spawn('sh', args)`): a holder under several fixed keys (`h.o.args`), each branch of a `?:`, `||`, `&&` or `??` (`const args = fast ? ['-c', a] : ['-c', `dig ${d}`]`), and a spread of an array literal or of a binding that holds one (`spawn('sh', [...args])`), which is read in place. A spread the rule cannot read may hold options, so the words after it are still read (`[...flags, '-c', cmd]`). These are new reports.

One report goes away: for a holder with the same key at two depths, `const h = { args: ['-c', cmd], o: { args: ['-c', 'ls'] } }; spawn('sh', h.o.args)`, the rule read the outer `args` and reported; it now reads the list the call names. Under two or more keys that list is read from the literals alone, so the report stays whenever the list could be something else: each object on the way must be an object literal, written in place or held in a `const` whose only uses are its declaration and this read (`const base = {...}; const h = { o: base }; base.args[1] = cmd` reports, and so does any other use of `h`), and each key must be written once in its literal as a plain property, with no spread, computed key, getter, setter, method or second property of that name in the literal. A key on the way that is not a fixed name (`h[k].args`, `h[1].args`) under a `const` object literal reports as well, and any other path is read as before, by the last key of the chain in the top object, so every path that reading reported still reports except the one the literals pin.

`Number(x)` in an `sh -c` command is reported, as it is under `exec`: a number can be negative, and a leading `-` is an option.
