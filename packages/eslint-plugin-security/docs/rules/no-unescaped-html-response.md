# `noctcore-security/no-unescaped-html-response`

> HTML built from a runtime value and sent as a response (`res.send`, `ctx.body`, `new Response`, ...), or bound to a raw template variable, must escape or sanitize the value for where it lands.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Express sends a string body as `text/html`, so a value concatenated into it is parsed as markup. A
name of `<img src=x onerror=alert(1)>` runs as script in whoever opens the page:

```ts bad
export function greet(req, res) {
  res.send('<p>Hello ' + req.query.name + '</p>');
}
```

```ts good
import escapeHtml from 'escape-html';

export function greet(req, res) {
  res.send('<p>Hello ' + escapeHtml(req.query.name) + '</p>');
}
```

Escaping is only enough where it is enough. An escaped value still runs as script at the start of
a URL attribute (`javascript:alert(1)` has nothing to escape), inside an unquoted attribute (a space
starts a new one), in an event handler (the browser decodes the entities before running it) and in
a `<script>` or `<style>` element (escaping stops nothing there):

```ts bad
import escapeHtml from 'escape-html';

export function link(req, res) {
  res.send(`<a href="${escapeHtml(req.query.next)}">Continue</a>`);
}
```

```ts good
export function link(req, res) {
  res.send(`<a href="https://example.com/continue?next=${encodeURIComponent(req.query.next)}">Continue</a>`);
}
```

Template engines escape by default, which is why a value that skips escaping is marked by hand
(`{{ bio | safe }}` in nunjucks, `<%- bio %>` in EJS). That marker is where reflected and stored XSS
come back.

The rule judges the HTML being built, not where each value came from, the way
`no-shell-interpolation` judges a command string: a value read from the database (stored XSS)
counts the same as one read from the request.

## What it flags

A body that, followed through the code that builds it, has author text containing a tag (`<`
followed by a letter, `/` or `!`) or a React server render (`renderToString`,
`renderToStaticMarkup`), and a runtime part that is not safe where it lands (see below).
The report is on that part. The bodies it reads:

- `res.send(x)`, `res.end(x)` and `res.write(x)` on a receiver in `responseObjects` (`res`,
  `response`), also after calls that return the response (`res.status(200).send(x)`);
- `reply.send(x)` on a receiver in `replyObjects` (`reply`) once an HTML content type is set on it:
  Fastify sends a string as text otherwise. The same goes for the return value of an async handler
  that takes the reply as a parameter (`async (request, reply) => { reply.type('text/html'); return
  html; }`);
- `ctx.body = x` and `ctx.response.body = x` on a receiver in `contextObjects` (`ctx`), unless no
  content type is set and the body starts with author text that is not `<` on every branch of a
  `?:`, `||` or `??`: Koa sends that as text;
- `new Response(x, init)` and `new NextResponse(x, init)` (from `next/server`) whose `init` sets an
  HTML content type, as in a Next route handler: a literal, or a `const` headers object or
  `Headers` instance (with its `.set` / `.append` calls). A call with no `init` (which defaults to
  `text/plain`) and one whose `init` the rule cannot read (a parameter, a spread such as
  `{ ...cfg }`, a member such as `cfg.init`) are left alone, so non-HTML helpers do not
  false-positive. The exception is a name read inside a `with` body and declared outside it, used
  as the `init` or as the `headers` value of a literal `init`: the `with` object may supply it, so
  it counts as HTML. That `with` check comes first, so an `init` parameter read inside a `with`
  body reports (`with (o) { return new Response(x, init); }`), while a spread or member `init`
  stays silent there too;
- the return value of a Nest route handler (`@Get`, `@Post`, ... from `@nestjs/common`, also
  `@common.Get()` on a namespace import): the Express platform sends a returned string as `text/html`. A `@Header('Content-Type', ...)` with a
  type that is not HTML, `@Render`, `@Redirect`, `@Sse` or a `@Res()` / `@Next()` parameter
  leaves it alone. The Fastify platform sends a string as text, but the rule cannot tell the
  platform from the handler, so it reports there too.

The body is followed through templates and `+`, both sides of `?:` and `||` (the left side of `&&`
is only written when falsy), `String.raw`, in-file `const` bindings that build markup or hold
constant text (read as author text, so a quote in `const OPEN = "JSON.parse('"` opens a string in a
script), `let` accumulators (`html += row`, `html = html + row`, in loops and callbacks too),
array accumulators (`rows.push(row)` then `rows.join('')`), `[...].join(sep)` and
`list.map(fn).join(sep)` (every `return` of the mapper), `.concat`, a constant template filled by
`.replace` / `.replaceAll` at a string or plain regex placeholder (`tpl.replace('{{name}}', q)`),
and in-file helpers that return markup (every `return`), with their parameters bound to the call's
arguments unless the helper writes them.

A placeholder is read with the value in place only when `.replace` writes the value as it is: a
replacer function of this file, a constant without `$`, a number or `encodeURIComponent` output. A
replacement string applies `$` patterns (`` $` ``, `$'` and `$&` copy author text into the value's
place), and escape-html leaves `$` alone, so any other replacement may land anywhere and must be
safe in a tag; when it is safe only in text, the report says the `$` patterns are why and suggests
a replacer function. A value an earlier `.replace` wrote may hold a later placeholder, so the later
replacement is judged there too.

Any other call or template tag given markup (``layout(`<h1>${q}</h1>`)``, `dedent`, the common-tags
`html` tag, a decoder, or a string method that cuts, pads or rewrites it: `.slice`, `.padStart`,
`.split`, `.trim`, a `.replace` that is not a placeholder fill) is opaque: the rule cannot tell that
it keeps the escaped text escaped and in place. The markup it is given is still read where the call
stands, so an unsafe value in it is reported; every other value it is given may land anywhere and
must be safe in a tag; and the call itself is reported where it lands when nothing inside it is. A
string method called on markup returns markup, so it counts with no author tag around it. An
escaping module (common-tags `safeHtml` included) is judged as a value.

Two kinds of call count with no author tag around them too, so they are reported even as the whole
body (`res.send(he.decode(page))`), when an argument is markup built in this file: written in
place, held in a `const`, or moved from one of those through a property or element of a literal
(`holder.value`, `items[0]`), a destructuring, a spread of an array literal, a TypeScript cast,
`await Promise.resolve(page)`, a callback run in place, a `let` assigned once or a function of this
file that returns its parameter.

- **A decoder**, which turns the escaped text in the markup back into markup: the global
  `decodeURIComponent`, `decodeURI`, `unescape` and `atob` (when nothing shadows them, also as a
  member of `globalThis`, `window`, `self` or `global`), and by their import or `require` (under any
  local name, also as a `const` bound to one) `he` `decode` / `unescape`, the `entities` decoders
  (`decode`, `decodeStrict`, `decodeHTML`, `decodeHTMLStrict`, `decodeHTMLAttribute`,
  `decodeHTML4`, `decodeHTML4Strict`, `decodeHTML5`, `decodeHTML5Strict`, `decodeXML`,
  `decodeXMLStrict`), html-entities `decode` / `decodeEntity`, `unescape` of lodash, lodash-es,
  underscore, validator and html-escaper (`lodash.unescape`, `lodash/unescape`,
  `lodash-es/unescape` and `validator/lib/unescape` as the whole module), and escape-goat
  `htmlUnescape`.
- **A function read from the request**, which may return anything: a member of `req`, `request` or
  `ctx` under `query`, `params`, `body`, `headers`, `cookies`, `files` or `file`
  (`req.query.render(page)`, `req.body.fn(page)`), a Nest `@Body()` / `@Query()` / `@Param()` /
  `@Headers()` parameter or a member of one, or a `const` bound to one of these.

An unsafe value in the markup is reported as before; when there is none, the call is. Other values
given to these two kinds of call (an options object) are not judged. The result is followed on to
the body through a `const`, `String(...)`, a string method (`.trim()`, `.toString()`), `+` and a
template: `const out = he.decode(page) + ''; res.send(out.trim())`. Markup with no runtime value in it
is fixed text before and after, so `res.send(decodeURIComponent('<p>static</p>'))` is not
reported. A decoder given no markup
(`res.send(he.decode(q))`, `res.send(unescape(escapeHtml(q)))`) is a body with no author markup,
which the rule does not flag; inside markup it is reported like any unescaped value
(`` `<p>${he.decode(q)}</p>` ``). Decode first and escape the result instead:
`` `<p>${escapeHtml(he.decode(q))}</p>` ``. Any other call from elsewhere that is the whole body
(``res.send(layout(`<h1>${escapeHtml(q)}</h1>`))``) is not reported itself: only the values in the
markup it is given are judged.

```ts bad
export function report(res, rows) {
  let html = '<ul>';
  for (const row of rows) {
    html += '<li>' + row.title + '</li>';
  }
  res.send(html + '</ul>');
}
```

```ts bad
export async function profile(res) {
  const row = await db.query('SELECT name FROM users WHERE id = $1', [1]);
  const page = `<h1>${row.name}</h1>`;
  res.send(page);
}
```

nunjucks `renderString(template, context)` and `ejs.render(template, data)` with a literal
template, inline or in a `const`, and a literal context object: each output (`{{ user.bio }}`,
`<%= bio %>`, `<%- locals.bio %>`, `<%- locals["bio"] %>`, a nunjucks `{% set b = bio | safe %}`
alias) is looked up in the object, through nested literals. A raw
output (`| safe`, also after other filters; inside `{% autoescape false %}`; any output once the
file configures nunjucks with `autoescape` other than `true`; EJS `<%-`, and `<%=` too when the
options replace `escape` or `escapeFunction`) is reported when its value is not safe where it
lands. EJS options are read from a literal third argument (or a `const` holding one), and from the
data object when there is none, as EJS does: `delimiter`, `openDelimiter`, `closeDelimiter`
and `localsName` change how the template is read. When the options cannot be read in full (not a
literal, a spread or computed key, in the data too when it holds the options, `outputFunctionName`, `client` or another option that changes the output), or
the file writes a setting on `ejs` (`ejs.escapeXML = ...`, `ejs.delimiter = ...`) or hands it to a
call, every value in the data object is judged as raw element text. An escaped output is reported
only where escaping is not enough (`<a href="{{ url }}">`, `<script>var u = <%= name %></script>`).

```ts bad
import nunjucks from 'nunjucks';

export function bio(req) {
  return nunjucks.renderString('<div>{{ bio | safe }}</div>', { bio: req.body.bio });
}
```

```ts good
import nunjucks from 'nunjucks';

export function bio(req) {
  return nunjucks.renderString('<div>{{ bio }}</div>', { bio: req.body.bio });
}
```

### Where a value lands

The author text before each runtime part decides where it lands, read the way a browser tokenizes
HTML (tags, attributes and their quoting, comments, and the elements whose content is not markup).

| Where | Safe there |
| --- | --- |
| Element text, `<textarea>`, `<title>`, a comment, a script data block | an escaper, a sanitizer (element text only), `encodeURIComponent`, a guard that refuses `<` and `&` |
| A double-quoted attribute | an escaper, `encodeURIComponent`, a guard that refuses `<>&"'` and backtick |
| A single-quoted attribute | an escaper that also encodes `'` (escape-html, he, lodash `escape`, html-escaper, entities, a `.replace` chain covering `'`), a guard as above |
| An unquoted attribute | `encodeURIComponent`, the global `escape`, a guard that refuses whitespace, quotes and `<>&` |
| The start of a URL attribute (`href`, `src`, `action`, `formaction`, ..., a meta refresh `content` after its delay, an SVG `animate` / `set` `to`, `from`, `by` or `values` item) before the author text fixes a scheme | `encodeURIComponent` (no `:` survives), a guard that also refuses `/`, `\` and `:` |
| A tag or attribute name, `<script>`, `<style>`, an event handler (`on*`), a `style` or `srcdoc` attribute, a URL after `javascript:` or after a scheme built from a runtime part, a `data:` URL in an `iframe`, `frame` or `embed` `src` or an `object` `data` | only a constant, a number, or a literal allowlist; in `<script>` code, also serialize-javascript and htmlescape output |
| Inside a `'`, `"` or backtick string, or a comment, in a `<script>` | only a constant, a number, or a literal allowlist |

A number (`Number()`, `parseInt`, `Math.*`, `.toFixed()`, arithmetic, `Date.now()`,
`new Date().toISOString()`), a boolean, a literal, an in-file `const` literal and a value bound by
`for (const x of LIST)` over a literal array nothing changes are safe anywhere.

`.length` and `.size` count as numbers unless the requester may have built the object they are read
from: `?items[length]=<img ...>` makes `req.query.items.length` a string. `rows.length` and
`const { length } = rows` are asked the same question, and the pattern one more (below). A count is
reported when its object is

- `query`, `params`, `body`, `headers` or `cookies` of the request (`ctx.request`, `c.req` and a
  `request.clone()` too), a value read from one of them, a parameter decorated `@Body()`, `@Query()`,
  `@Param()` or `@Headers()`, or what `req.json()`, `c.req.valid(...)`, `readBody(req)` or
  `readBody(event)` returns. The decorator may have that name in the file or where it is exported. The
  files a form parser lists, the fields of `c.req.parseBody()`, the names and values of headers
  (`const { headers } = req; headers.accept.length`) and those of a looped list of cookies are not
  input, but `req.file.size`, `req.files.length` and `req.headers.accept.length`, read straight off the
  request, are reported;
- parsed from request text by a data parser: `JSON.parse(req.body.raw)`,
  `qs.parse(req.url.split('?')[1])`, `safeJsonParse(...)`. Text is followed through any method called
  on it (`x.toLowerCase()`, `x.match(re)[1]`), a decoder, the chunks of the request stream
  (`for await (const chunk of req)`, `req.on('data', ...)`) and the content of an uploaded file;
- made by `Object.fromEntries(...)`, `cookie.parse(...)`, `url.parse(x, true).query` or Node's
  `querystring.parse(...)` from names the requester picks, or filled under such names
  (`o[key] = value`). Only the count of that object itself is reported: a field of a form, a header, a
  cookie or a search parameter is a string;
- one of these reached through a binding, `||` / `??` / `?:`, a destructuring, a spread,
  `Object.assign` or a merge or clone helper, an array element, a write through another name of the
  object, or a function of the same file (its parameters and what it returns) that is called by its
  name, as a method of the object or class it is written in, or through `call`, `apply` or `bind`;
- an object literal whose own `length` or `size` is not shown to be a number
  (`{ size: row.name }`), or one given such a `length` later (`o.length = row.bio`).

```ts bad
export function summary(req, res) {
  const { items } = JSON.parse(req.body.raw);
  res.send(`<p>${items.length} items</p>`);
}
```

```ts good
export async function results(req, res) {
  const hits = await db.search(req.query.q);
  const { length } = hits;
  res.send(`<p>${length} results, ${hits.length} shown</p>`);
}
```

A field read straight off the name `req`, `request` or `ctx` is the request's (`request.headers.length`).
A value destructured from such a name is too, unless the file binds the name to something else
(`const request = buildRequest()`, `requests.map((request) => ...)`, an import). The request is also
found as the first parameter of a route handler, and under `req` or `request` of a context (`c.req`,
`event.node.req`, `this.ctx.request`). A parameter nobody in the file fills counts as a context, so
`entry.request.headers.length` is reported in an exported function that takes `entry`.

`const { length } = x`, with `length` as the only key, is held to more. It is also reported when a
coarser reading of the file finds a way from the request to `x`, whatever the order of the statements:
a function called through a parameter, a factory, an alias, a list of functions or a parent class
(`safe(() => JSON.parse(req.body.raw))`), a write through any other name of the object
(`cart.lines.find(isOpen).tags = req.body.tags`, `(by[key] ||= []).push(x)`), a value the file keeps on
`this`, a `Map` or a global, one the same handler puts on `res.locals` or the session, an element of a
list that may have moved, or a helper of the file that fills `x` from the request in one of its calls. `x.length` may stay quiet on
such a route.

Everything else is trusted, whatever request text went into it: `await db.search(req.query.q)`,
`validate(req.body)`, a schema's `Body.parse(req.body)`, the same functions passed by name
(`req.json().then(Body.parse)`, `ids.map(findProduct)`), a parameter or an import, and so is a string
or a new list made from request input (`String(req.query.q)`, `Object.keys(req.query)`), and the bytes
of a body (`await getRawBody(req)`). `length` is also a number after a check that the value is an array
or a string (`Array.isArray(v)`, `v instanceof Array`, `typeof v === 'string'`), where the rule can
rely on it:

- before the read, when `v` is a `const`, or a `let` or a parameter nothing writes again:
  `if (!Array.isArray(v)) return;`;
- in the same expression, for a member of such a name too:
  `Array.isArray(body.items) ? body.items : []`, `Array.isArray(body.items) ? body.items.length : 0`;
- for the elements `filter`, `find` or `findLast` lets through:
  `tags.filter((tag) => typeof tag === 'string')`, `groups.filter(Array.isArray)`.

These stay reported although the code checked them:

- a member checked by an `if`: `if (!Array.isArray(body.items)) return;` and then `body.items.length`.
  Bind it first (`const { items } = body`) and check that;
- a field read straight off the request, or a `const` bound to one (`const tags = req.body.tags`);
- a `let` that is written again;
- elements checked with `every` in an `if` (`if (!tags.every((tag) => typeof tag === 'string')) return;`),
  and a value checked by `switch (typeof value)`;
- a check made by another function: `assert(Array.isArray(v))`, `_.isArray(v)`, `isStringArray(v)`, or
  a validator that leaves its result on the request (`c.req.valid('json').items`);
- an `if` that leaves through a function the rule does not know to throw (`ctx.throw(400)`).

A value that takes more than a few thousand steps to follow is reported as well. Where the rule cannot
tell, `Number(x.length)` is accepted.

A destructured `size`, and a destructured `length` beside other keys
(`const { length, width } = await load()`), are held to more, because they are as often text fields
of a record. They count only at the top of a `const` pattern, with no default value, when this file
shows the source to be a collection: an array, string or template literal, `Array.from(...)`,
`Array.of(...)`, `new Array(...)`, the result of `.map(...)`, `.filter(...)` or `.split(...)`,
`new Map(...)` / `new Set(...)`, or a `const` declared once and bound to one of these. A type
annotation or a cast proves nothing in either form (`const tags: string[] = req.body.tags`).

Neither form follows request data through an `eval`, a parser under another name
(`const { parse } = JSON`), a function of another module that returns or fills its argument, or that
stores a callback and calls it later (an event emitter), a decorator of your own, a request field only a
framework or a plugin fills (`req.fields`, `req.signedCookies`), a request under another name
(`(r, res) => ...` inside a wrapper), or a lambda `event`. `x.length` does not follow it through `this`,
a class field, `req.session`, `ctx.state`, a `Map` entry, `Reflect.get` or `Object.defineProperty`
either, and neither form follows what one handler leaves on `res.locals`, `req.session` or `ctx.state`
for another.

`JSON.stringify` inside a `<script>` is reported: a value of `</script><script>alert(1)//` closes
the element. Use serialize-javascript or htmlescape there, as a JS expression, not inside a string:
`var state = ${serialize(data)};` is safe, while `JSON.parse('${serialize(data)}')`,
`"${serialize(data)}"` and a template literal are reported, because neither library escapes `'` or
backticks and their own `"` closes a double-quoted string. The rule reads the script text before
the value to tell: a quote escaped with `\` does not open or close a string, and a quote inside a
regex literal (`/'/g`, `/[a-z']/`) opens nothing. A `/` starts a regex at the start, after an
operator or punctuation (`( , = : [ ! & | ? { ; + - * % < > ~ ^`), after a reserved word
(`return`, `typeof`, `instanceof`, `in`, `new`, `delete`, `void`, `throw`, `case`, `do`, `else`,
`default`, `extends`), after a spread `...`, and after the `)` of an `if`, `while`, `for` or
`with` head. After any other `)`, a `]`, a name, a number (`1.` included) or a string it is
division. Whitespace and comments end a word (`q` then a newline then `return` is two words), a
name reads every identifier character (combining marks, ZWNJ, `·`), and a name right after `.`
or `#`, or written with a `\u` escape, is never a keyword (`a.return / 2`, `a.if(x)`,
`this.#in / 2`). Where the rule
cannot tell, a `/` that does not start a comment makes it stop treating anything later in that
script as code, so it reports: after `}` (a block, or an object or function expression), `++`,
`--`, `.`, or a word that is a keyword only in some places (`of`, `await`, `yield`, `get`, `set`,
`async`, `let`, `static`). A value inside a regex body (`/${q}/i`) is never code.

Author text is read as the browser reads it: a comment also ends at `<!-->`, `<!--->` and `--!>`,
and character references in a URL (`&#106;avascript:`, `javascript&colon;`) are decoded before
the scheme is read, with the leading spaces and the tabs and newlines the browser drops left out.
A URL start the rule cannot shorten below 256 characters that way (a long character reference, a
meta refresh head) counts as a script URL. A meta `content` holds a URL when an earlier `http-equiv` is `refresh` (or not
literal).

A `<script>` whose first `type` attribute is a literal JSON or plain text type
(`application/json`, `application/ld+json` and other `+json` types, `text/json`, `text/plain`) is a
data block no script runs: only its `</script>` matters, as in a `<textarea>`. Any other type stays
script, since the browser or a library may run it: a JavaScript type, `module`, `importmap`,
`speculationrules`, `text/babel`, `text/x-template` (Vue reads `{{ }}` in it), a type with
parameters (`text/javascript; charset=utf-8`), an empty type, a type with a runtime part and a type
written with a character reference (`text&#47;javascript`). The HTML escape states inside a script are followed: after
`<!--` then `<script>`, a `</script>` does not end the element until a `-->` comes first.

### What makes a value safe

- **An escaper or sanitizer recognized by its import.** `he` (`encode`, `escape`), `entities`,
  `escape-html`, `html-escaper`, `escape-goat`, `lodash` / `lodash-es` / `underscore` /
  `lodash.escape` (`escape`), `validator` (`escape`), `xss`, `sanitize-html`, `dompurify`
  (`DOMPurify.sanitize`, and instances made with `DOMPurify(window)`), `isomorphic-dompurify`,
  `react-dom/server` (`renderToString`, `renderToStaticMarkup`), `serialize-javascript` and
  `htmlescape`, through `import` (default, named or namespace) or `require` (whole, destructured or
  `.name`), under any local name. A bare name alone proves nothing: `mysql.escape`,
  `conn.escape`, `mongoSanitize.sanitize` and an unbound `xss(x)` are reported. The global
  `encodeURIComponent` and `escape` count when nothing shadows them. The outermost call decides:
  `DOMPurify.sanitize(marked.parse(x))` is safe, `marked.parse(DOMPurify.sanitize(x))` is not.
- **Options that keep the protection on.** sanitize-html with `allowedTags: false`,
  `allowedAttributes: false`, `allowVulnerableTags`, a `script`, `style`, `textarea`, `option`,
  `svg` or similar tag, an `on*` or `srcdoc` attribute (also through a glob such as `o*` or
  `s*`, which match `onerror` and `srcdoc`), a `javascript:` scheme, a `data:` scheme for a tag
  in `allowedSchemesByTag` other than `img`, `audio`, `video`, `source`, `image` and `track`, a
  `data:` scheme in `allowedSchemes` with `iframe` or `frame` allowed, `transformTags` or
  `textFilter`; DOMPurify with `RETURN_DOM`, `RETURN_DOM_FRAGMENT`, `RETURN_DOM_IMPORT`,
  `IN_PLACE`, `ALLOW_UNKNOWN_PROTOCOLS`, `SAFE_FOR_XML: false`, `ALLOWED_URI_REGEXP`,
  `CUSTOM_ELEMENT_HANDLING`, a `script`, `iframe` or similar tag in `ADD_TAGS` / `ALLOWED_TAGS`,
  an `on*` attribute in `ADD_ATTR` / `ALLOWED_ATTR`, a URL attribute (`href`, `src`, ...) in
  `ADD_URI_SAFE_ATTR`, a tag other than those media tags in `ADD_DATA_URI_TAGS`, a `NAMESPACE`
  other than XHTML or a `PARSER_MEDIA_TYPE` other than `text/html`; xss with `onTag`,
  `onTagAttr`, `onIgnoreTag`, `onIgnoreTagAttr`, `safeAttrValue`, `escapeHtml` or a dangerous
  tag in `whiteList`; he with `allowUnsafeSymbols`; serialize-javascript with `unsafe`: each of
  these counts as no sanitizer. Options must be an object literal, inline or in a `const` that is
  not exported and is only handed to sanitizer calls; anything else (a spread, a shared config from
  another file) counts as unknown, so as unsafe.
- **No shared config that switches protection off.** The default export of `dompurify` and
  `isomorphic-dompurify` is one instance: a `setConfig` on it (as `DOMPurify.setConfig`, through
  a `const` alias, or as the named `setConfig` export, also through `.call` or `.apply`) whose config fails the checks above, or
  cannot be read, makes every `sanitize` of that module untrusted in the file, the named
  `sanitize` export included. So does handing the module binding to a call, assigning it, or
  writing one of its members (a destructuring target included). An instance made with `DOMPurify(window)` keeps its own config. A
  write to `sanitizeHtml.defaults` or `xss.whiteList` (an assignment, a `push`, `Object.assign`,
  a `const` alias or object that is then changed, or the module handed to a call) makes every call
  of that module untrusted; reading them is fine when the value is copied (`.concat()`,
  `.slice()`, `.length`) or handed straight to the sanitizer.
- **React rendering without unsafe inner HTML.** `renderToString` and `renderToStaticMarkup`
  escape text, but write `dangerouslySetInnerHTML` as is. The rendered element is read, with every
  component, element and object it names in this file, and a `dangerouslySetInnerHTML` (JSX or a
  `createElement` props object) counts only when its `__html` is safe as element text (a
  constant, or sanitized). The `{ __html }` object is read inline or through the exact moves
  below: a `const` holding it counts only while nothing can change it (the same rule as any held
  object). The `dangerouslySetInnerHTML` being judged, on a plain element such as `<div>`, is the
  one use that does not end the trust; the same object on another element, on a component, a
  custom element or in a `createElement` props object, a write, an alias that is written, or a
  helper with a default parameter does. A JSX element is a value too: a write through one
  (`el.props.dangerouslySetInnerHTML.__html = x`) on the element being judged is not seen. A
  component imported from another file or received as a parameter cannot be read, and counts as
  safe.
- **A configured escaper** in `sanitizers`, trusted to encode `&`, `<`, `>` and `"`: element text
  and double-quoted attributes. The name is trusted only for a helper the rule cannot read: one
  imported from another file, or not declared in this file. A function declared in this file is
  judged by its body alone, with the same proof as inline code, whether or not its name is in
  `sanitizers`: a `function escapeHtml(s) { return s.replace('<', '&lt;'); }` is reported, and one
  whose `.replace` chain also covers `'` is safe in single-quoted attributes too. Any other local
  binding (a parameter, a reassigned function, a value built at run time) proves nothing. A dotted
  entry (`utils.escapeHtml`) is trusted the same way, by the name it starts from: imported,
  `require`d or not declared in this file; an object, class or parameter of this file proves nothing.
  Either kind stops counting once the file may change it: a write to the name other than its
  declaration, to a member on the way to the callee (`utils.escapeHtml = ...`, `utils[k] = ...`,
  also as a destructuring target: `[utils.escapeHtml] = ...`), or `Object.assign` /
  `Object.defineProperty` / `Object.defineProperties` / `Object.setPrototypeOf` / `Reflect.set` /
  `Reflect.defineProperty` / `Reflect.deleteProperty` / `Reflect.setPrototypeOf` on one of them;
  the same through an alias (`const u = utils; u.escapeHtml = ...`) or, for a name the file does
  not declare, through the global object (`globalThis.utils = ...`, also `window`, `self`,
  `global`, and an alias of one: `const g = globalThis; g.utils = ...`). For such a name the trust
  also ends when the file uses the global object for anything but a member read or write, an
  alias that is never reassigned, `||` / `&&` / `??` / `?:` (judged by where the result goes),
  `typeof`, `!`, `void`, a comparison, `in`, `instanceof` or an `if` test: handed anywhere else
  (`patch(globalThis)`), its members may change unseen. The same goes for a file with `this`
  outside every function and class, `eval`, `Function` or a `with` statement, each of which can
  reach the global object without naming it.

  A dotted entry is an object the rule follows by its name, and it also stops counting when the
  file:
  - reaches for the prototype of the object or of a member on the way: `utils.__proto__`,
    `utils.constructor`, `utils.prototype`, `Object.getPrototypeOf(utils)`,
    `Reflect.getPrototypeOf(utils)`, `Reflect.get(utils, key)`, `Object.create(utils)`, a
    destructured `__proto__` or `constructor`, `__defineGetter__` / `__defineSetter__`;
  - reads a member of it under a key computed at run time for anything but calling it or a member
    of it, a `typeof`, a comparison or a test (`utils[k].escapeHtml = ...`, `patch(utils[k])`);
  - lets the object, or a member on the way, go anywhere that is not one of the reads below.

  These are reads, and leave the entry trusted:
  - a call of the object or of a member of it, a test (`if (utils)`), a binary operator, a unary
    operator other than `delete`, an untagged template, a statement of its own, and `await`,
    `||`, `&&`, `??`, `?:` and the last item of a sequence, whose result is walked as the object
    itself: `Object.assign(utils || {}, x)`, `(await utils).escapeHtml = f` and
    `patch(utils ?? {})` end the trust, `(utils || {}).version` does not;
  - an alias (`const u = utils`) and a destructuring declaration
    (`const { escapeHtml: e } = utils`), each followed on: for `utils.html.escape`, a destructured
    `html` is an alias of `utils.html`. A rest element, a key computed at run time and
    `__proto__` / `constructor` in the pattern are not reads;
  - an argument of `console.*`, or of an `Object.*` / `Reflect.*` method that only reads (the
    globals, not a local binding of that name, and with no spread before the object):
    `Object.keys`, `values`, `entries`, `assign` (as a source), `getOwnPropertyNames`,
    `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `getOwnPropertyDescriptors`, `hasOwn`,
    `is`, `isFrozen`, `isSealed`, `isExtensible`, and `Reflect.has`, `ownKeys`, `isExtensible`,
    `getOwnPropertyDescriptor`, `preventExtensions`. This holds while the file itself leaves
    `console`, `Object` and `Reflect` alone: it only calls them, reads their members under fixed
    keys or takes their `typeof`; reads no member of that name on any other object
    (`this.console`, `globalThis.console`, `globalThis[k]`); does not import or `require` a
    module of that name (`console`, `node:console`) or one whose name is computed at run time;
    does not hand the global object on; and has no `this` outside every function, no `eval`,
    `Function` or `with`. For
    `utils.html.escape`, `values`, `entries`, `assign` and the descriptor reads share
    `utils.html` with their result, so given `utils` they are not reads;
  - `Object.freeze(utils)`, `Object.seal(utils)` and `Object.preventExtensions(utils)`, which
    return the object: the call is walked as the object itself, so
    `Object.freeze(utils).escapeHtml = f`, `const u = Object.seal(utils); u.html.escape = f` and
    `outside(Object.freeze(utils))` end the trust;
  - an argument of a function of this file (a declaration never reassigned, or a `const` bound
    to a function), whose parameter is followed like an alias
    (`function debug(u) { console.log(u.version); }`). This needs every parameter of the function
    to be a plain name (no rest, default or destructuring parameter anywhere in the list), no
    spread among the call's arguments, a function that does not read `arguments`, a parameter
    that takes the argument (an argument past the last parameter is a read only for an arrow
    function, which has no `arguments`), and a file with no `eval`, `Function` or `with`. A
    method call (`fn.call(null, utils)`) is not followed. Inside the function the parameter may
    only be read by a member (`u.version`, `u.escapeHtml(x)`, also from a closure). Any other use
    of it, or of a member on the way to the callee, ends the trust: an alias (`const v = u`), a
    destructuring, a store, a `return`, a test, `console.log(u)`, another call given it, a write;
  - an export: `export { utils }`, `export default utils`. Other modules reach the object without
    it, and what they do to it is not read. It is a read only while the file cannot import it
    back: no `import`, `export ... from`, `require` or `import()` of a relative path that
    resolves to the file itself (or of a path computed at run time), no `import()` at all, and
    no direct write to a member through an imported or `require`d binding
    (`other.utils.escapeHtml = f`). A write one step further from another import (an alias of
    it, a destructuring of it, a function given it) is not seen, with or without the export;
  - a store in a property, as a statement of its own (`app.locals.utils = utils`,
    `exports.utils = utils`, `module.exports = { utils }`), in a file that cannot read it back.
    The rule cannot follow every route to the slot, so it asks the whole file for these, and
    keeps the report when one is missing:
    - no enumeration or reflection on any object: `Object.keys`, `values`, `entries`,
      `getOwnPropertyNames`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor(s)`,
      `Reflect.ownKeys`, `Reflect.get`, `Object.assign` with a source that is not an object
      literal, `for...in`, an object spread of anything but a literal (`{ ...other }`), a rest
      element in an object pattern, `Object` or `Reflect` used other than to call a method of
      them, or a member named `Object` / `Reflect` (`JSON.stringify` is fine);
    - no member read or destructuring under a key computed at run time, and none, on any other
      object (`this` included), named like a key on the way to the slot (`locals` and `utils` in
      `app.locals.utils`, so `req.app.locals`, `res.locals` and `this.locals` all count), like a
      key of the stored literal, or, for the export object, `exports`;
    - `this` only read by a member under a fixed key; no `eval`, `Function` or `with`;
    - the value stored does not start from a parameter (a caller knows it under its own name);
    - the target is a chain of fixed keys, and a literal around the object has fixed keys and no
      getter;
    - the name the target starts from is an import, a `const` bound to the result of a call
      (`const app = express()`), or a name the file does not declare and does not reach through
      the global object (see the first paragraph); every other use of that name reads another member under a fixed key
      (`app.get(...)`), is an export, a `typeof` or a comparison, or stores the name the same
      way (`module.exports = app`, followed two stores deep);
    - for `module.exports` and `exports` (read together, as the one CommonJS export object): no
      load of a relative path that resolves to the file itself or of a path computed at run
      time, no member of `require` (`require.main`, `require.cache`), no `require` used other
      than to call it, no member of `module` other than `exports`, and no `this` outside every
      function.

  A second import or `require` of the module the entry's name comes from is the same object
  under another name, and is followed like an alias: `import u2 from './utils'; u2.escapeHtml = f`
  ends the trust, as does `ns.utils.escapeHtml = f` through a namespace import beside a named
  one.

  Everything else hands the object on and ends the trust: a call from elsewhere given the object
  (`patch(utils)`, `render(utils, data)`, `res.render('page', { utils })`), `new Renderer(utils)`,
  the object as `this` (`fn.call(utils)`, `fn.apply(utils)`, `fn.bind(utils)`,
  `Reflect.apply(fn, utils, [])`), a tagged template, a `return`, an array or object literal that
  is not stored as above, a store on `this` or on a parameter, a parameter stored inside a
  function of this file, and any other `Object.*` / `Reflect.*` method. A bare entry (`escapeHtml`) names a function, not an object, so only the
  writes in the first paragraph end its trust. A reassigned `require` of an escaping module no
  longer counts as that module either.
- **A `.replace` / `.replaceAll` chain** that encodes at least `&`, `<`, `>` and `"`. A step counts
  for a character only when it is global (`replaceAll`, or a regex with `g` and no `y`), its
  pattern consumes every occurrence of the character (`/</g`, `/[&<>"]/g`, `/&|</g`, not
  `/^</g` or `/[<]*/g`), and it writes text with no markup character: an entity, nothing, a lookup
  in a literal table that covers the character (`c => MAP[c]`, the table never changed), or
  `'&#' + c.charCodeAt(0) + ';'`. `q.replace('&', '&amp;')` only replaces the first `&`, and
  `q.replace(/[&<>"]/g, (c) => c)` and `'$&'` put the match back, so neither counts. A later step
  that writes a markup character (`.replace(/&lt;/g, '<')`) undoes the chain; `<br>` written for a
  newline keeps it, in element text and quoted attributes.
- **A safe value that moves.** A value that is safe where it lands stays safe after a move the
  rule can read exactly: a `const`, a TypeScript cast, `await x` or `await Promise.resolve(x)` (not when the file can add `then` to a prototype, by naming `prototype`, `__proto__`, `defineProperty`, `defineProperties`, `setPrototypeOf` or `getPrototypeOf`, or by reading a member by a name it does not spell; the await is then not the value and is reported), a function of
  this file that returns its parameter unchanged, a property or element read by a fixed key from an
  object or array literal (`holder.value`, `items[0]`), a `const` destructuring of one
  (`const { name } = safe`, `const [first] = items`, with no default value or rest element on the
  way), the one parameter of a callback that is not `async` and runs in place
  (`[x].forEach((v) => ...)`, `Promise.resolve(x).then((v) => ...)`), and a `let` declared empty
  and assigned once by a statement before the read. An object or array held in a binding is read
  only as a `const` literal of plain data (fixed keys; no method, getter, setter, function value,
  spread or hole; no `__proto__`, `constructor` or `prototype` key) that is not exported, not
  declared at the top level of a classic script (another script can change it there; a file
  configured as `script` counts as one even when it is plainly CommonJS, and so does every file
  under a legacy `.eslintrc` setup without `sourceType`), and that
  the file only reads: by a fixed key, by a `const` destructuring declaration of fixed keys
  (`const { name, bio } = safe`; no default value, rest element or computed key, and a name bound
  to a nested object or array is held to this same rule), by `{ ...holder }`, in an untagged
  template, or in a test or comparison. A write anywhere in the file (`safe.name = raw`,
  `Object.assign(safe, x)`, `safe` as a destructuring target), the holder given to a call or
  aliased by anything but a `const` held to the same rule, or an `eval` that can reach it ends
  this: the value read from it is judged as an unknown one and reported. A moved value is still
  judged for the place it lands in, so an escaped value read from a holder into a `<script>` or an
  unquoted attribute is reported.
- **A guard** before the response, in the same function, with an `if` that exits (or an `if`
  around it): an allowlist (`includes` / `has` on in-file literals, `===` against literals) or a
  regex anchored at both ends, without the `m` flag or a `.`, that admits none of the characters the
  place needs refused (see the table). With the `u` flag, letter and number classes (`\p{L}`,
  `\p{N}`) are read as admitting no markup.
  The check may be made on a value that holds the checked binding through exact moves (a `const`
  alias, a local function that returns its parameter unchanged, an entry of a `const` object or
  array literal that is only read, the one element an inline callback receives), when no binding on
  the way is assigned after its declaration and the checked binding is not a `var`. The result of
  the check may pass through such a function inside the test (`if (!forward(ok)) return;`) or reach
  the call inside a callback run where it is passed (`[ok].forEach((relay) => { if (!relay) return;
  ... })`, one parameter, not `async`), for a checked binding that is never written or changed after
  its declaration.

```ts good
export function list(req, res) {
  const sort = String(req.query.sort);
  if (!['asc', 'desc'].includes(sort)) return res.status(400).json({ error: 'sort' });
  res.send(`<p>Sorted ${sort}</p><script>window.sort = '${sort}';</script>`);
}
```

## What it does not flag

`res.json` / `res.jsonp`, a body that is not built with markup in this file (`res.send(data)`, an
object, a Buffer), and a write after a literal non-HTML content type set on every path to it: an
unconditional statement before the write in an enclosing block, or a call in the write's own chain
(`res.type('text/plain')`, `res.type('text').send(x)`, `res.set('Content-Type',
'application/json')`, `res.writeHead(200, { 'Content-Type': 'text/plain' })`, `ctx.type =
'text/plain'`). A type set in one branch only, inside a `try`, or in a callback does not count, and
any HTML, XML or SVG type (or one the rule cannot read) set before the write keeps it reported.

```ts good
export function note(req, res) {
  res.type('text/plain');
  res.send('<p>' + req.query.note + '</p>');
}
```

Not read: what a call from elsewhere returns (it stays opaque), a meta `http-equiv` written after `content`, a nunjucks `{% set %}{% endset %}` block,
a template string built at run time, a context object that is not a literal (or has a
spread), a template loaded from a file (`res.render('page', ...)`), engines other than nunjucks and
EJS, a nunjucks output that is a function call or a literal, HTML written over several
`res.write` calls (each is judged alone), HTML built in one function and sent from another unless
through a helper that returns it (a parameter the helper writes no longer counts as the argument),
a helper that returns no markup and has more than declarations and one `return` (one that returns
markup is read at every `return`),
`DOMPurify.addHook`, a sanitizer config or default changed in another file, an escaper named in
`sanitizers` (or the object a dotted entry starts from) that is written in another module, or in
this file through a value code from elsewhere returns (`require('./utils').escapeHtml = ...`
written in place, `getHelpers().escapeHtml = ...`): the rule reads one file and follows the object by its name, and whether a URL in `<script src>` or `<iframe src>` points at another host
(a fixed scheme is all the rule checks there). A method with a string method's name (`.replace`,
`.slice`, ...) is taken to be the string method, without type information.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `responseObjects` | `string[]` | `['res', 'response']` | Receivers whose `send`, `end` and `write` write an HTML-capable response body. Setting this replaces the defaults. |
| `replyObjects` | `string[]` | `['reply']` | Receivers whose `send` sends a string as text unless an HTML content type is set on them (Fastify). Setting this replaces the defaults. |
| `contextObjects` | `string[]` | `['ctx']` | Receivers whose `body` assignment is the response (Koa). Setting this replaces the defaults. |
| `sanitizers` | `string[]` | `['escapeHtml', 'escapeHTML', 'htmlEscape', 'encodeHTML']` | Escapers trusted to encode `&`, `<`, `>` and `"`, for helpers imported from another file or not declared in this one; a function declared in this file is judged by its body instead. An entry with a dot (`utils.escapeHtml`) matches that callee when the name it starts from is imported, `require`d or not declared in this file; one without matches a call by that bare name, never a method. Neither counts once the file may change it: a write to the name, to an alias of it or to a member on the way to the callee (destructuring targets included), `Object.assign` / `Object.defineProperty` / `Reflect.set` and the like on one of them, or the same through the global object or an alias of it. A dotted entry also stops counting when the file reaches for the object's prototype (`__proto__`, `constructor`, `Object.getPrototypeOf`), or lets the object go anywhere but a read the rule lists (a call of it, a test, `console.*`, a reading `Object.*` / `Reflect.*` method, a function of this file that only reads it, a destructuring declaration, an export, a store in a property the file never reads back): a call from elsewhere given the object (`render(utils, data)`) ends the trust. The full list is under [What makes a value safe](#what-makes-a-value-safe). Setting this replaces the defaults. |

Escaping modules count by their import whatever `sanitizers` says (see above).

```js
'noctcore-security/no-unescaped-html-response': [
  'error',
  { responseObjects: ['res'], sanitizers: ['escapeHtml', 'utils.escapeHtml'] },
]
```

## When not to use it

A JSON API that never builds HTML gains nothing from it. A server that renders HTML through a
templating engine with files on disk is better served by keeping autoescape on and reviewing raw
markers in the templates themselves.

## Related

- `require-sanitized-html`: the browser sinks (`dangerouslySetInnerHTML`, `innerHTML`,
  `insertAdjacentHTML`).
