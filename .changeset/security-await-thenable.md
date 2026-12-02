---
"@noctcore/eslint-plugin-security": patch
---

An awaited value is no longer read as the value itself when the file can add `then` to a prototype (`Object.prototype.then = f`, `Object.defineProperty`, and the other prototype names, or a member read by a name the file does not spell). `res.redirect(await '/home')` and `exec(await 'ls')` stay reported there. The same await in a file that cannot add `then` is still the literal. Rules that share the fixed-origin and proven-literal checks report more in those files. Nothing that was reported goes quiet.
