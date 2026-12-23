# `noctcore-security/no-user-controlled-redirect`

> A redirect whose target **origin** is not fixed at authoring time is an open redirect. Enabled in
> `recommended`.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

```ts bad reports=2
// `?next=https://evil.com` sends the user anywhere
res.redirect(req.query.next);

// the userinfo trick: `returnTo = "@evil.com"` makes the host evil.com
res.redirect(302, `${appUrl}${returnTo}`);
```

```ts good
// literal or same-origin path
res.redirect('/login');
res.redirect(302, `/users/${id}`);
```

```ts good options={"trustedOrigins":["this.shared.appUrl","buildAuthErrorRedirect()"],"sanitizers":["sanitizeReturnTo"],"trustedPaths":["OAUTH_TWO_FACTOR_CHALLENGE_PATH"]}
// trusted origin closed by `/`, or followed by a sanitized path (see options)
res.redirect(302, `${this.shared.appUrl}/dashboard`);
res.redirect(302, `${this.shared.appUrl}${sanitizeReturnTo(flow.returnTo)}`);
```

The second bad example is the one worth the rule. `${appUrl}${returnTo}` looks origin-fixed, and it
is safe exactly as long as some sanitizer upstream keeps `returnTo` a path. If that sanitizer ever
regresses, nothing at the redirect site says so. This rule does.

## What it flags

The URL argument of each configured redirect callee goes through the same fixed-origin analysis as
`no-user-controlled-fetch-url`: author-written text, in-file `const` resolution, `+`, `new URL(input,
base)`. A same-origin relative path passes; a runtime host, a runtime value right after a lone `/`,
a runtime value right after relative text that can still grow into a scheme which leaves the
origin, runs script or opens an operating system protocol handler (`` `h${x}` `` with
`x = 'ttps://evil.com'`, `java`, `dat`, `vb`, `ms-` for `ms-msdt:`, `se` for `search-ms:`, `vs`
for `vscode:`, `stea` for `steam:`, `zoom` for `zoommtg:`, in any case), or a runtime value right after an origin that no `/`, `?` or `#` has closed is flagged.
The handler list holds Windows `ms-*` handlers (every scheme that starts with `ms-` counts), `search-ms`, `vscode`, application handlers such as `steam`, `zoommtg`, `jnlp`, `microsoft-edge`, `slack`, `mailto`, `tel`, `ssh` or `vnc`, and the like; it is a list, so a handler it does not name is not seen.
Relative text no such scheme starts with (`` `page${x}` ``, `` `users${id}` ``) passes: the runtime
part can only turn it into a path or a scheme that does not leave the site.

The analysis judges the target's origin, not where the value came from, so a URL read from the
database (a stored open redirect) or from the `Host` header counts the same as one read from the
query string.

### `Location` headers

A redirect is also a `Location` header plus a 3xx status. On a receiver named in `responseObjects`
(`res`, `response`, `reply` by default), these are checked like `res.redirect`:

- `res.location(url)` (in the default `redirectCallees`);
- `res.set('Location', url)`, `res.header('location', url)`, `res.setHeader('Location', url)`,
  `res.append('Location', url)` and `res.appendHeader('Location', url)`, with the header name in
  any case, also when a binding holds it (`const L = 'Location'`), and through a computed method
  (`res['setHeader'](...)`);
- `res.set({ Location: url })`, `reply.headers({ Location: url })` and
  `res.writeHead(302, { Location: url })`, also with a computed key (`{ [L]: url }`), Node's array
  forms (`['Location', url]` and `[['Location', url]]`), `res.setHeaders(new Map(...))` or
  `new Headers(...)`, and a headers holder built earlier in the file (`const headers = {}`, then
  `headers.Location = url`, `headers.set(...)`, `headers.push(...)` or `Object.assign(headers, ...)`).
  The holder can also be a conditional or logical expression (`ok ? { Location: url } : {}`,
  `ok && { Location: url }`, each branch read), `Object.fromEntries(...)`, or an object with a
  `get Location()` getter, and the writes can go through an alias (`const a = headers`),
  `Reflect.set(headers, 'Location', url)`, `Object.defineProperty(headers, 'Location', { value })`
  (or `{ get }`), or an index write of a pair (`headers[0] = ['Location', url]`). `writeHead` reads
  each argument after the status, so `res.writeHead(302, { Location: url }, undefined)` is read;
  a header name joined from fixed pieces (`'Loc' + 'ation'`) counts as `Location`, and so does a
  name whose runtime piece can finish it into `Location` (`'Loc' + n`) or that can hold more than
  16 texts that could each still be part of `Location` (text no join can turn into `Location`,
  such as `X-Trace`, is left out of the count). A name passed down a chain of aliases is read
  whole, however long the chain; past 256 aliases in one chain it counts as `Location`. Bindings
  that write each other in a cycle are computed together to a fixed point, so each holds every
  name its writes allow, whatever order the writes come in.

Outside Express and Fastify, `Response.redirect(url)` (in the default `redirectCallees`) and the
`headers` of `new Response(body, init)`, `new NextResponse(body, init)`, `Response.json(data, init)`
and `NextResponse.json(data, init)` are read the same way, with the `headers` key quoted or
computed too. So is `r.headers.set('Location', url)` (or `append`) on a Fetch response, also after
`const h = r.headers` or `const { headers } = r`: `r` comes
from one of those constructors, from a static call on `Response` or `NextResponse`
(`NextResponse.next()`), or is a receiver in `responseObjects`.

SvelteKit's `redirect(status, location)` puts the target second. The default `redirect` sink reads
argument 1 when argument 0 is a number literal (`redirect(302, url)`) or when `redirect` is imported
from `@sveltejs/kit`, under any name or through a namespace import (`kit.redirect(status, url)`),
and argument 1 is there and is not a number literal. `redirect(url)` is read at argument 0, and so
is a kit call with one argument or a number literal second (`redirect(next)`,
`redirect(next, 302)`): SvelteKit throws on those at run time, but they still name the target.

A sink after calls that return the response is still on the response:
`res.status(302).set('Location', url)`, `reply.code(302).header('Location', url)` and
`res.status(302).redirect(url)` are all read.

```ts bad
export function back(req, res) {
  return res.status(302).set('Location', String(req.query.next)).end();
}
```

```ts bad
export function middleware(request: Request) {
  const response = new Response(null, { status: 302 });
  response.headers.set('Location', new URL(request.url).searchParams.get('next') ?? '/');
  return response;
}
```

```ts bad reports=2
const LOCATION = 'location';

export function back(req, res) {
  res.writeHead(302, [LOCATION, String(req.query.next)]);
}

export function GET(request: Request) {
  return Response.redirect(new URL(request.url).searchParams.get('next') ?? '/');
}
```

## What it does not flag

- A literal URL, or a same-origin relative path even with a runtime segment (`/users/${id}`).
- A `trustedOrigins` match closed by `/`, `?` or `#`, or followed by a sanitizer's result or a
  trusted path; a sanitizer's result on its own.
- Redirect calls not listed in `redirectCallees` (`ctx.redirect` needs configuring), header
  writes on receivers not in `responseObjects`, and a `Headers` object that never reaches a
  response (`new Headers()` then `headers.set('Location', url)` with no `new Response` around it).
- A host-pinned target: the URL's host was read with `new URL(url).hostname` (or `.host` /
  `.origin`, with no base argument) into a binding, that binding passed an allowlist before the
  redirect (an `if` that exits, or an `if` around it), and the URL was not written after the read.
  The allowlist is `includes` / `has` on in-file literals, `===` against literals, or a regex
  anchored at both ends, without the `m` flag or a `.` wildcard, whose every alternative ends in a
  literal domain of at least two labels, bounded by `^`, a dot or `://`: right before the domain
  comes `^`, a literal `\.`, a group whose every alternative ends in `\.`, or a literal `://` (only
  an `origin` holds one) (`^(app|docs)\.example\.com$`, `^([a-z]+\.)?example\.com$`,
  `^(?:[a-z0-9-]+\.)*example\.com$`). `^[a-z0-9.-]*example\.com$` accepts `evilexample.com` and
  `^[a-z]+\.com$` accepts any `.com` host, so neither counts. A domain that ends in a common
  public suffix (`vercel.app`, `github.io`, `netlify.app`, `pages.dev`, `s3.<region>.amazonaws.com`, `co.uk` and similar) needs
  one more literal label before the suffix: `^[a-z0-9-]+\.vercel\.app$` accepts anyone's
  `evil.vercel.app`, while `^[a-z0-9-]+\.myapp\.vercel\.app$` counts. The list is short and built
  in; a public suffix it does not know is read like any other domain of two labels. `const` aliases and
  `String(url)` are followed. The host can also be checked inline:
  `if (!HOSTS.includes(new URL(url).hostname)) return;`. A change to the URL object after the check
  (`u.host = x`, `Object.assign(u, ...)`, `Reflect.set(u, ...)`, a write through an alias, or
  handing `u` to a function) cancels it, and so does a change after its text was read into a
  binding (`const h = u.href; u.host = x;` then the check: `h` is the text from before the
  change). The text of a checked URL object may also be read by destructuring:
  `const { href } = u; res.redirect(href)`, with a fixed key and no default value. A `const`
  destructuring that only binds string fields of a `new URL(...)` object (`href`, `origin`,
  `protocol`, `username`, `password`, `host`, `hostname`, `port`, `pathname`, `search`, `hash`) is
  not a change to it; one that takes `searchParams`, a rest element or a default value is.
- A `hostname` or `host` check counts only for a `Location` header a receiver in `responseObjects`
  writes (`res.redirect`, `res.set(...)`, `reply.redirect` and the rest). Browsers refuse to follow
  such a header to a scheme other than http(s). Any other sink (`redirect()`,
  `NextResponse.redirect`, `Response.redirect`, `new Response(...)`, `r.headers.set(...)` on a Fetch
  response, a configured callee) may hand
  the URL to a client-side router, where `javascript://app.example.com/%0aalert(1)` passes a host
  check and runs. There, only an `origin` check counts: the origin of a URL that is not http(s) is
  `null`.
- A same-site path: the function checked the binding before the redirect (an `if` that exits, or
  an `if` around it) with `startsWith('/')` while refusing `startsWith('//')`, `startsWith('/\\')`
  (or `includes('\\')`) and a tab, a line feed and a carriage return (`includes('\t')`, ...,
  or a one-class regex such as `/[\t\n\r]/`), or with a regex that starts `^\/` followed by a
  character that cannot be `/`, `\`, a tab or a line break (`^\/[a-z0-9]`, `^\/[^\/\\\s]`).
  Browsers read `/\evil.com` and `/<tab>/evil.com` as `//evil.com`, and Node lets a tab through
  in a raw header, so a check that refuses only `//` and `/\` keeps the report. When the value is
  searched bare (`next.includes('\t')`), the `startsWith('/')` check must read the bare value too:
  `String(next).startsWith('/')` with a bare `next.includes(...)` lets an array through.
- A value read from an in-file table of literal destinations: `TABLE[key]`, `TABLE.key` or
  `MAP.get(key)` on a `const` object or `new Map([...])` whose values are all literals, never
  exported, declared at the top level of a classic script, or changed (also with a literal fallback, `TABLE[key] ?? '/'`).
- A value checked against a literal allowlist (`if (!TARGETS.has(to)) return`, with `TARGETS` an
  in-file `new Set([...])` or array of literals that never changes), alone or followed by text that
  starts a query or a fragment (`${to}?from=login`).
- A literal origin with no path followed by a value known to start with `/`:
  `'https://app.example.com' + (next.startsWith('/') ? next : '/')`. The literal fixes the host,
  so `//` or `/\` after it only changes the path.
- The path of a URL object compared to a literal origin, with `//` paths refused, and not changed
  after the check: `u.origin === ORIGIN && !u.pathname.startsWith('//')`, then `u.pathname`
  (optionally `+ u.search` / `+ u.hash`). The parts may be names bound by
  `const { pathname, search } = u`. The URL must not change after the parts were read either:
  `const p = u.pathname; u.pathname = '/';` then the check leaves `p` unchecked. A URL object built with `new URL(...)` in every
  assignment (`try { u = new URL(x, base) } catch { u = new URL(FALLBACK) }`) can also be
  host-pinned through `u.hostname`.

Checks are read where the value is used: a check in `ok ? target : '/'` counts for `target`, a
`const` boolean (`const ok = LOCAL.test(next)`) stands for its test, and a `const` holding the target
(`const target = ok ? next : '/'`) is followed, each branch on its own.

A check may be made on a value that holds the target through exact moves, and its result may
travel the same way:

- the checked value is a `const` alias of the target (`const relay = next;
  if (!LOCAL.test(relay)) return;`), the target passed through a local function that returns its
  parameter unchanged (`LOCAL.test(forward(next))`), an entry of a `const` object or array literal
  that is only read and is neither exported nor declared at the top level of a classic script
  (`{ value: next }.value`, `[next][0]`), a `const` destructuring of such a
  literal, or the one element an inline callback receives (`[next].forEach((relay) => ...)`). This
  counts only when no binding on the way is assigned after its declaration and the target is
  not a `var`; a binding that is assigned later (`let relay; relay = next;`, a reassigned
  parameter), a helper that returns another parameter or changes the value, a holder that is
  written, a key computed at run time and a destructuring default all keep the report;
- the result of the check passes through such a function inside the test (`forward(ok) ? next :
  '/'`), or reaches the redirect inside a callback run where it is passed, for a target that is
  never written after its declaration (`[ok].forEach((relay) => { res.redirect(relay ? next :
  '/'); })`, with one parameter, not `async`).

```ts good
const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;

function forward(value) {
  return value;
}

export function back(req, res) {
  const next = String(req.query.next);
  const relay = next;
  if (!LOCAL.test(relay)) return res.redirect('/');
  res.redirect(next);
}

export function jump(req, res) {
  const next = String(req.query.next);
  const ok = LOCAL.test(next);
  res.setHeader('Location', forward(ok) ? next : '/');
  res.statusCode = 302;
  res.end();
}
```

```ts bad reports=2
const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;

// the check ran on what `next` held before it was written again
export function back(req, res) {
  let next = String(req.query.next);
  const relay = next;
  next = String(req.query.other);
  if (!LOCAL.test(relay)) return res.redirect('/');
  res.redirect(next);
}

// `pick` returns its second parameter, so the check is on the literal
function pick(first, second) {
  return second;
}

export function jump(req, res) {
  const next = String(req.query.next);
  if (!LOCAL.test(pick(next, '/home'))) return res.redirect('/');
  res.redirect(next);
}
```

A local-path regex may use a
lookahead for the second character (`^\/(?![\/\\])[\x21-\x7e]*$`); the characters after it must
then be a plain class that admits no tab or line break unless the lookahead refuses them.

```ts good
const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;

export function back(req, res) {
  const next = String(req.query.next);
  const ok = LOCAL.test(next);
  res.writeHead(302, { Location: ok ? next : '/' });
}
```

```ts bad
// `/\evil.com` passes this check and leaves the site
export function back(req, res) {
  const next = String(req.query.next);
  if (!next.startsWith('/') || next.startsWith('//')) return res.redirect('/');
  res.redirect(next);
}
```

```ts bad
// `/<tab>/evil.com` passes this check: the browser drops the tab
export function back(req, res) {
  const next = String(req.query.next);
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return res.end();
  res.set('Location', next).sendStatus(302);
}
```

```ts good
export function back(req, res) {
  const next = String(req.query.next);
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || /[\t\n\r]/.test(next)) {
    return res.redirect('/');
  }
  res.redirect(next);
}
```

```ts bad
// the check only logs, and `/example\.com$/` also matches `evilexample.com`
export function go(req, res) {
  const target = String(req.query.next);
  const host = new URL(target).hostname;
  if (!/example\.com$/.test(host)) console.warn('unexpected host', host);
  res.redirect(target);
}
```

```ts good
// only two hosts get past the check
export function go(req, res) {
  const target = String(req.query.next);
  let host = '';
  try {
    host = new URL(target).hostname;
  } catch {
    return res.status(400).end();
  }
  if (!/^(app|docs)\.example\.com$/.test(host)) return res.status(403).end();
  res.redirect(target);
}
```

When the URL argument is an object literal, the URL is read from its `urlProperty` (default `href`),
and an object without that property is skipped. That is what keeps TanStack Router quiet:
`throw redirect({ to: '/dashboard' })` names a route, while `redirect({ href })` is a real location.

```ts good
// a route, not a location
throw redirect({ to: '/auth/login', search: { redirect: location.href } });
```

```ts bad
// a runtime location
throw redirect({ href: search.next });
```

A check on a raw request value stops counting once other code receives the value. A query, body or
cookie value may be an array (`?name[]=a`), which the code that receives it can change after the
check ran. This covers a `const` taken as it is from `req.query`, `req.body` or `req.cookies` (also
`ctx.request.body` or `await request.json()`), then passed to a call before the redirect: `logger.info(x)`,
`db.find({ x })`, an imported `isSafe(x)`, or the same through a `const` object or array that holds
it. Test `typeof x === 'string'` in the check, or take `String(...)` of the value: a string cannot
change. The test has to be written on the name itself, in the condition: a loose `x == 'a'` proves
nothing, since an array can pass it. Some calls only read the value: `console.log(x)`, `fetch(x)`,
`String(x)` and `Number(x)` written with the bare global name (not `globalThis.fetch(x)` or
an imported `fetch`), literal regexes, and functions called on an import of `node:path` or on a
`const` bound to `require('path')`.
A few things are not followed, so the check still counts there: a function declaration (without
overloads) or `const` function of the same file called by its name, a value nested deeper in an
argument, one copied to another name first, and a call written inside another function or callback
(`db.$transaction(async (tx) => tx.log.create({ x }))`, `items.forEach(() => save(x))`), unless the
check or the redirect is directly in that same function.
Other calls count when the rule cannot tell that they only read, also a method or class of the same
file and an earlier use in `res.redirect`.
So does a call in a branch that leaves, unless that branch is an arm of an `if`, a `case` or a
`catch` block whose last statement is itself a `return`, `throw`, `break` or `continue`. A `try` or
`finally` block and a loop body that end that way still count:
`try { return res.send(await cache.get(x)); } catch {}`.

```ts bad
export function handler(req, res) {
  const next = req.query.next;
  // `logger.info` receives next, which may be an array
  if (!/^\/[a-z]+$/.test(next)) return res.status(400).end();
  logger.info(next);
  res.redirect(next);
}
```

```ts good
export function handler(req, res) {
  const next = req.query.next;
  // a string cannot change after the check
  if (typeof next !== 'string' || !/^\/[a-z]+$/.test(next)) return res.status(400).end();
  logger.info(next);
  res.redirect(next);
}
```

### Values in an async callback

Other code can run while an `async` callback waits, so its parameter counts as the checked value
only when that value is text or another primitive, which nothing can change. The callback is written
in place without a name, as the only argument of `Promise.resolve(x).then(...)` or of a method on a
one-element array (`[x].map(...)`), with one plain parameter it never writes. A `.then` also needs a
file that leaves the global `Promise` alone, as
[no-shell-interpolation](./no-shell-interpolation.md#where-the-command-is-read) describes. These
values count, also through a name that is never assigned again:

- a literal other than a regex, a template literal, or the result of an operator (`'/' + x`);
- a string built by `join` with a literal separator on an array written there
  (`['/a', x].join('/')`), or by `concat` on a string literal or template (`'/'.concat(x)`). Any
  other `join` or `concat` counts only inside `String(...)`, within the limit on names below;
- `String(x)` and `encodeURIComponent(x)`;
- `.href` and `.searchParams.get(k)` of a `new URL(...)`, written there or held by a `const` of a
  function that only reads it, as below;
- a name that a check before the call proves a string (`typeof x === 'string'`, `LIST.includes(x)`);
- an imported HTML escaper given such a value: `escapeHtml(x)`, `encodeHtml(x)`, `sanitizeHtml(x)`,
  `htmlEscape(x)`, or `sanitize(x)` / `escape(x)` on an import, with options that hold only literals;
- `a || b`, `a ?? b`, `a && b` and `c ? a : b` when `a` and `b` both count.

A value more than eight names and operands away from the call does not count, and neither does one
longer than 500 tokens.

Every name read in such a value has to count itself, also inside `String(...)` or a template,
because an array it holds may have changed between its check and the moment the text was made.
`String(req.query.next)` and `String(query.next)` count, but not a member of an object the file
makes itself (`{ next }`, `new Box(next)`). `String(raw)` with `const raw = req.query.next` or
`const { raw } = req.query` does not, in the call or in a name before it, unless `raw` was proven a
string first. Convert the member itself: `String(req.query.next)`. A call of a function or class of
the same file does not count either (`String(label())`, or an `escapeHtml` declared there), because
it may read such a name itself: import the function. Only the text given to an imported HTML escaper
may be made from any name (`DOMPurify.sanitize(String(raw))`), because no check has to speak for
what it returns.

A URL object can change after its check, so its text counts only when every use of the `const` reads
a property (`url.hostname`, `url.href`) or calls `url.searchParams.get(k)`. As soon as the object is
handed on, renamed, taken apart by a pattern or written, also through a cast (`patch(url as any)`),
or is declared outside a function, the call keeps its report.

Check the value before the call that hands it on, or check the parameter inside the callback
(`if (!LOCAL.test(target)) return;`). A check of the outer name inside the callback does not count:
in `Promise.resolve(String(raw)).then(async (target) => { if (!LOCAL.test(raw)) return; ... })`,
`raw` may have changed since `target` was taken from it.

Any other value keeps the report. `req.query.next` checked only by a regex may be an array, and a URL
object can be written: hand on the text instead (`String(req.query.next)`, `url.href`). The result of
a check handed to an `async` callback does not count either.

```ts good
const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;

export async function back(req, res) {
  const next = String(req.query.next);
  if (!LOCAL.test(next)) return res.redirect('/');
  await Promise.resolve(next).then(async (target) => {
    await req.session.save();
    res.redirect(target);
  });
}
```

```ts bad
const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;

// `next` may be an array, which other code can change during the `await`
export async function back(req, res) {
  const next = req.query.next;
  if (!LOCAL.test(next)) return res.redirect('/');
  await Promise.resolve(next).then(async (target) => {
    await req.session.save();
    res.redirect(target);
  });
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `redirectCallees` | `CalleeSpec[]` | see below | Call shapes that redirect. Setting this replaces the defaults. A callee on a receiver in `responseObjects` is also read as a redirect builder (`response.redirect().toPath(url)`, `ctx.response.redirect().toPath(url)`, a binding that holds the builder, `response.redirect(path).toPath(url)`). |
| `responseObjects` | `string[]` | `['res', 'response', 'reply']` | Receivers whose header writes (`set`, `header`, `headers`, `setHeader`, `append`, `appendHeader`, `setHeaders`, `writeHead`) are checked for a `Location` header. A `hostname` / `host` check counts only for these receivers; other sinks need an `origin` check. Setting this replaces the defaults. |
| `trustedOrigins` | `string[]` | `[]` | Expressions (source text) that are a fixed-origin URL. `name()` matches any call to `name`. |
| `sanitizers` | `string[]` | `[]` | Functions whose result is a safe same-origin path. |
| `trustedPaths` | `string[]` | `[]` | Expressions (source text) that hold a safe same-origin path, e.g. an imported constant. |

A `CalleeSpec` is `{ name, object?, urlArgument?, urlProperty? }`: `name` is the method or function
name; `object` the receiver source text, omitted for a bare call; `urlArgument` the index of the URL
argument, or `'last'` (default `0`); `urlProperty` the property to read when the URL argument is an
object literal (default `'href'`).

Default `redirectCallees`:

| Call | URL argument |
| --- | --- |
| `redirect(url)` (Next.js, Remix, React Router), `redirect(status, url)` (SvelteKit) | 0, or 1 after a number literal or for an `@sveltejs/kit` import with a second argument that is not a number literal |
| `NextResponse.redirect(url)` | 0 |
| `reply.redirect(url)` (Fastify v5) | 0 |
| `res.redirect([status,] url)` (Express) | last, or 0 when the last argument is a status or a boolean and the first is not a number |
| `response.redirect([status,] url)` (Express), `response.redirect(url, forwardQuery, status)` (AdonisJS) | last, or 0 as above |
| `response.redirect().toPath(url)` (AdonisJS), also `ctx.response.redirect().toPath(url)`, a binding that holds the builder, `response.redirect(path).toPath(url)`, and after `.status(...)`, `.withQs(...)` and `.clearQs()` | 0 of `toPath` |
| `res.location(url)` (Express) | 0 |
| `response.location(url)` (Express) | 0 |
| `Response.redirect(url[, status])` (Fetch API) | 0 |

`'last'` covers both Express forms: `res.redirect(url)` and `res.redirect(302, url)`. A callee read
by its last argument reads the first one instead when the last is a status or a boolean and the
first is not a number: `res.redirect(url, 302)`, `res.redirect(url, STATUS)` when that binding holds
only numbers, `res.redirect(url, '302')` (also `300`, `301`, `303`, `307`, `308`), and
`response.redirect(url, true, 301)`. A string that is not one of those statuses is not a status.
A binding counts only from the writes this file shows. It does not count when an `eval` can reach
it (`eval(code)` in the same function, or anywhere a top-level binding can see), when the read sits
inside a `with` body, or when it is a `var`, `let` or function at the top level of a classic script
(another script on the page can write it). `new Function(...)` cannot see a local, so a local status
next to it still counts, and a `const` at the top level of a classic script still counts. When the
last argument is not a status, every argument that is not a status is read, so an unknown status
stays reported. This holds for a configured callee with `urlArgument: 'last'` too.

The redirect builder is read on a response object only: `X.redirect(...)` where `X.redirect` is a
redirect callee and `X` is in `responseObjects` (a member named that counts too, as in
`ctx.response`), then `toPath(url)`. The same call held in a binding is read when a write of the
binding that can still hold at the `toPath` call is that builder, either side of a `? :`, `&&`, `||`
or `??` included. The rule follows the function's paths to find those writes: branches, loops
(a write later in the body reaches the next pass), `switch` cases, labels, `break`, `continue`,
`return` and `throw`. A plain `=` on every path in between replaces the builder, and so does a
`let` declared afresh on each loop pass. `back()` and `toRoute(...)` take no URL and are not read,
and a `toPath` on anything else is not a sink.

```ts bad reports=5
export default class SessionController {
  async store({ request, response }) {
    // the builder
    response.redirect().toPath(request.input('next'));
    response.redirect().status(303).withQs().toPath(request.input('next'));
    // a binding that holds the builder on one path
    const r = request.input('stay') ? null : response.redirect();
    r.toPath(request.input('next'));
    // a builder written later in the loop reaches the next pass
    let b = null;
    for (const step of request.input('steps')) {
      b.toPath(step);
      b = response.redirect();
    }
    // the target first, then the flags
    return response.redirect(request.input('next'), true, 301);
  }
}
```

### `redirectCallees`

```js
'noctcore-security/no-user-controlled-redirect': ['error', {
  redirectCallees: [
    { object: 'res', name: 'redirect', urlArgument: 'last' },
    { object: 'ctx', name: 'redirect' },                    // Koa
    { object: 'reply', name: 'redirect', urlArgument: 1 },  // Fastify v4: reply.redirect(302, url)
  ],
}],
```

### `trustedOrigins`, `sanitizers`, `trustedPaths`

A worked example for a NestJS OAuth controller that redirects back into the web app:

```js
'noctcore-security/no-user-controlled-redirect': ['error', {
  // `this.shared.appUrl` is config; `buildAuthErrorRedirect(appUrl, code)` returns a URL on it.
  trustedOrigins: ['this.shared.appUrl', 'buildAuthErrorRedirect()'],
  // Returns a validated same-origin path (starts with a single `/`).
  sanitizers: ['sanitizeReturnTo'],
  // Imported path constants the rule cannot read across files.
  trustedPaths: ['OAUTH_TWO_FACTOR_CHALLENGE_PATH'],
}],
```

```ts good options={"trustedOrigins":["this.shared.appUrl","buildAuthErrorRedirect()"],"sanitizers":["sanitizeReturnTo"],"trustedPaths":["OAUTH_TWO_FACTOR_CHALLENGE_PATH"]}
res.redirect(302, `${this.shared.appUrl}${OAUTH_TWO_FACTOR_CHALLENGE_PATH}`);
res.redirect(302, `${this.shared.appUrl}${sanitizeReturnTo(flow.returnTo)}`);
res.redirect(302, buildAuthErrorRedirect(this.shared.appUrl, code));
```

```ts bad options={"trustedOrigins":["this.shared.appUrl","buildAuthErrorRedirect()"],"sanitizers":["sanitizeReturnTo"],"trustedPaths":["OAUTH_TWO_FACTOR_CHALLENGE_PATH"]}
// still flagged: `flow.returnTo` was sanitized somewhere else, which this site cannot see
res.redirect(302, `${this.shared.appUrl}${flow.returnTo}`);
```

Entries match by source text with whitespace ignored. An entry ending in `()` matches any call to
that callee, whatever its arguments. For Next.js middleware, `trustedOrigins: ['request.url']` lets
`NextResponse.redirect(new URL('/login', request.url))` pass.

### Limits

A file counts as a classic script when its configured source type is `script`, even when it is
plainly CommonJS (`module.exports = h`): its top-level bindings are then not trusted, and checks on
them are reported. So does a legacy `.eslintrc` setup, where ESLint assumes `script` unless
`sourceType` is set. Configure such files as `sourceType: 'commonjs'` (or `'module'`).

The header name and the headers holder are read in the same file: a name imported from another
module, a receiver under another name (`const r = res`), a destructured method
(`const { setHeader } = res`) or a holder filled by a helper are not seen. Also not seen:

- a header name only known at run time as a whole (`res.setHeader(name, url)`);
- `Object.defineProperties`, a getter's `return` nested in a block, and an index write that puts
  the name and the value in separate slots (`hd[0] = 'Location'; hd[1] = url`);
- `r.headers.set(...)` on a response the rule cannot trace to a `Response` or `NextResponse` call
  (a parameter, a helper's result) unless its name is in `responseObjects`, `r.headers` carried in an
  array or object before the call (`[r.headers][0].set(...)`), and the init of other static calls
  (`NextResponse.next({ headers })`, `NextResponse.rewrite(url, init)`).

A redirect a framework performs inside its own response object is not a sink either: `this.redirect(url)`
or `this.#response.location(url)` in a class or object that implements the response is read as any
other method call, since a method name alone says nothing about the receiver. Koa's `ctx.redirect`
and `ctx.set('Location', ...)` are read once `ctx` is configured (see `redirectCallees` above, and
add `ctx` to `responseObjects`).

Checks the rule does not read, so the redirect after them is still reported:

- a check made by a function the rule cannot read as a check: one imported from another module
  (`if (!isLoginRedirectAllowed(target)) throw ...`), or a local one that returns a boolean
  (`isLocalPath(next) ? next : '/'`). A function that returns the validated value can be named in
  `sanitizers`; a function that only answers yes or no cannot. A name is never taken as proof;
- a value validated against data the file does not hold: redirect URIs registered in a database, a
  comparison with the request's own origin or `Host` header (`refererUrl.origin === requestUrl.origin`),
  a caller's fallback (`opts.fallback ?? '/'`);
- a check on a method result of a holder entry (`holder.value.startsWith('/')`), a spread in the
  test (`LOCAL.test(...[next])`), and a check whose result reaches the redirect inside an `async`
  callback, a callback with more than one parameter, a callback passed by name, or `.then(...)` on
  anything but `Promise.resolve(...)`, and a result read inside a callback without being handed to
  it as its one parameter (`[1].forEach((v) => { if (!ok) return; ... })`);
- inside a callback, a check on a `let` that is assigned after its declaration
  (`let u; try { u = new URL(x) } catch { ... }`): bind the checked value to a `const` first.
- an awaited literal (`res.redirect(await '/home')`) is the literal, unless the file can add `then`
  to a prototype: it names `prototype`, `__proto__`, `defineProperty`, `defineProperties`,
  `setPrototypeOf` or `getPrototypeOf`, or reads a member by a name it does not spell. The await is
  then not the literal and is reported.

A binding is followed into a redirect builder (`const r = response.redirect(); r.toPath(url)`) only
when it is declared by plain-name `var`s (any number of them) or one plain-name `let` or `const`,
and every write is a plain `=` in the function that declares it. A write in a nested function, a
compound write (`+=`), a destructured declaration, or a parameter or function that no `var`
redeclares means the binding is not read as a builder, so that `toPath` is not a sink. A parameter
or function declaration that a `var` redeclares (`function h(r) { var r = response.redirect(); }`)
holds a value that is not the builder from the start of the function, until a later write replaces
it; a parameter default (`r = response.redirect()`, `{ r = response.redirect() } = x`) counts as a
value the parameter can hold. Where the paths are not clear, the rule counts the builder write as
reaching the read, so these report even when the builder cannot actually be there:

- a read inside a nested function (a callback, a closure called later) counts every write of the
  binding, since the function can run after any of them. The one exception is a callback an array
  literal's method runs on the spot (`[x].forEach((v) => r.toPath(v))`), which sees the binding as
  it is once the call's other arguments have run;
- a read in a `catch` or `finally` block, or after a `try` with a `catch`, counts every write inside
  the `try` (`let r = response.redirect(); try { r = urls; } catch {} r.toPath(url)` reports), since
  a throw can come before any of them;
- a `break` or `continue` that leaves a `try` with a `finally` carries every write in that `finally`
  on top of what held at the jump, so an overwrite there does not hide the builder
  (`let r = response.redirect(); for (;;) { try { break; } finally { r = urls; } } r.toPath(url)`
  reports);
- a read in a class decorator, `extends` or computed key counts every write in that class's head,
  since decorators and keys run in a different order depending on the decorator flavor;
- a binding whose statements are too many to walk within the rule's step budget counts every write
  at every read. One walk serves every binding with more than one write in a function, within a
  budget that grows with how many bindings it serves; when a long-lived local stretches that walk
  past its budget, the builder binding is walked again over its own statements, so only a binding
  whose own statements are too many falls back to every write.

## When not to use it

If your redirects are all to external identity providers built from discovery documents, the rule
will flag each one; list the builder in `trustedOrigins` rather than turning the rule off.

## Credits

Based on a rule from [tsforge](https://github.com/boringstack-xyz/tsforge) (MIT).
