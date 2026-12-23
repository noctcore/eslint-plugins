---
'@noctcore/eslint-plugin-security': patch
---

A checked or escaped text handed to an `async` callback keeps its proof.

Behaviour change: `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `no-unescaped-html-response`, `require-path-containment` and `require-sanitized-html` no longer report `await Promise.resolve(next).then(async (target) => { await save(); res.redirect(target); })` when `next` is `String(req.query.next)` and was checked before. Nothing newly reports. The callback is written in place without a name, as the only argument of `Promise.resolve(x).then(...)` or of a method on a one-element array (`[x].map(...)`), and has one parameter it never writes. Other code can run while it waits, so the value has to be one nothing can change: a literal, a template, the result of an operator, `String(x)`, `encodeURIComponent(x)`, `.href` or `.searchParams.get(k)` of a `new URL(...)` that the function only reads, a name checked to be a string (`typeof x === 'string'`, `LIST.includes(x)`), such a value through an imported HTML escaper, or a choice between such values.

Everything else keeps its report, such as a raw `req.query.next`, a URL object, the text of a URL object that is handed on or written anywhere (`patch(url as any)`), the result of a check, text made from a name that holds a raw value (`String(raw)` with `const raw = req.query.next`: write `String(req.query.next)`), unless an imported HTML escaper returns it, or the result of a function of the same file, an `escapeHtml` declared there included. The check comes before the call or tests the parameter: a check of the outer name inside the callback does not count. Hand on the text instead: `Promise.resolve(url.href).then(async (href) => fetch(href))`.

Docs: /rules/security/no-user-controlled-redirect/
