---
'@noctcore/eslint-plugin-prisma': patch
---

Loading the plugin no longer loads `typescript`. Only `mutation-entry-must-reach-audit` uses the compiler, and it now loads it when it runs, so a config without that rule on a JavaScript parser saves the load, roughly 150 to 200 ms and its memory per ESLint process and worker. The rule reports exactly what it did before, in both the ESM and the CommonJS build.

`typescript` stays a required peer dependency. If it cannot be loaded, the plugin and its other rules still work, and `mutation-entry-must-reach-audit` stops the run with an error that names the rule and says to install `typescript`.
