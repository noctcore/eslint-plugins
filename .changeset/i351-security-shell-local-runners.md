---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` treats a function in the file that hands its parameter to a shell as a runner: a function declaration that is never reassigned, or a `const` arrow or function expression, whose plain, never written parameter is the whole command of a runner call in its body (`const sh = (cmd) => execSync(cmd)`, also inside a `new Promise` callback or through an exact move such as `const c = cmd; execSync(c)`) or a word of it that runs as a program (`` execAsync(`powershell.exe -Command "${cmd}"`) ``). A call that passes such a function text built from runtime parts is reported like `exec` (``sh(`git describe ${ref}`)``), unless the parts are proven. Only one level is followed, methods and functions kept in objects are not, and a runner in another module still needs `extraCallees`.
