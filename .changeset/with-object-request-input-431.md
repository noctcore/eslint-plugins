---
'@noctcore/eslint-plugin-security': patch
---

A name read inside a `with` body and declared outside it now counts as something the `with` object may supply, in the path, HTML response, nosniff and fetch rules.

Behaviour change: in a classic script, `require-path-containment`, `no-unescaped-html-response`, `require-nosniff-with-dynamic-content-type` and `no-user-controlled-fetch-url` can report new errors inside `with` bodies, including in projects that use `recommended` as-is.

In `require-path-containment`, a name read inside `with (req.query) { ... }` (any request object or member of one) and declared outside the body, or not declared at all, is request input: `with (req.query) { fs.unlinkSync('/srv/files/' + name) }` reports. A path resolved and checked for containment before a `with` no longer counts as checked when it is read inside the body, whatever the `with` object is, since the read may be the object's member. A guard written inside a `with (req.query)` body that reads names declared outside it (`req`, `path`, an allowlist) proves nothing either, so an allowlist, regex or `path.resolve` and `startsWith` check there still reports.

In `no-unescaped-html-response`, a `new Response` or `new NextResponse` whose `init`, or whose literal `init`'s `headers` value, is a name read inside a `with` body and declared outside it counts as HTML. That check comes before the parameter one, so an `init` parameter read inside a `with` body reports. A call with no `init` (it defaults to `text/plain`), an `init` parameter outside any `with`, and a spread (`{ ...cfg }`) or member (`cfg.init`) `init`, inside a `with` or not, stay silent.

In `require-nosniff-with-dynamic-content-type`, a call inside a `with` body no longer proves nosniff was set when the response it is called on, or the configured helper, is a name the `with` object may supply: a `const` alias of the response, the root of a configured member response such as `ctx.res`, or a configured helper.

In `no-user-controlled-fetch-url`, a request options name read inside `with (req.query)` and declared outside the body now reports even when it is a parameter: `with (req.query) { https.get('https://api.example.com/x', opts); }`.
