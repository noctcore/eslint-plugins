---
'@noctcore/eslint-plugin-observability': patch
---

Loading the plugin no longer loads `typescript`. The compiler is now loaded the first time `typed-event-names` reads the event names module, so a config that does not enable that rule (or lints files with no event field) saves the load, roughly 150 to 200 ms and its memory per ESLint process and worker. The rule reports exactly what it did before, in both the ESM and the CommonJS build.

`typescript` stays a required peer dependency. If it cannot be loaded, the plugin and its other rules still work, and `typed-event-names` stops the run with an error that names the rule and says to install `typescript`, where the plugin used to fail on import with a bare module-not-found error.
