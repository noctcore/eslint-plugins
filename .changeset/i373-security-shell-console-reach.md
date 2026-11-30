---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` decides more exactly whether logging `sh -c` args with `console` can change them. A file that can reach `console` without naming it now counts as one that may change it, so a name built from split text is covered (`globalThis['con' + 'sole'].log = f`): the file names `globalThis`, `global`, `window`, `self`, `eval`, `Function` or `createRequire`, reads the `constructor` member of any value, uses `this` outside every function or in a plain function, uses `module` for anything but `module.exports`, or loads a module whose name is not a string literal (`require(name)`, `import(name)`). These are new reports.

One report goes away: a string or template that mentions `console` no longer counts when a `console` call just prints it (`console.log('console output follows', args)`), whole or joined with `+` or a template, because printed text cannot name anything. A string anywhere else still counts (a key, a module name, text handed to another function).
