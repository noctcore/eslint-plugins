---
'@noctcore/eslint-plugin-security': patch
---

Treat `with`-supplied names as request input and refuse `with`-shadowed `Response` init and `nosniff` aliases.

In `require-path-containment`, identifiers supplied by an enclosing `with (req.*)` object are now traced as request input. In `no-unescaped-html-response`, `new Response` `init` or `headers` reads shadowed by `with` are treated as possibly HTML, while absent or unknown `init` parameters remain ignored. In `require-nosniff-with-dynamic-content-type`, `with`-shadowed response aliases no longer prove `nosniff` was set. Projects using `recommended` may see new errors where `with` shadows these bindings.
