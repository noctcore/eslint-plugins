# `noctcore-security/require-nosniff-with-dynamic-content-type`

> A response whose `Content-Type` comes from runtime data must also send `X-Content-Type-Options: nosniff`, or a browser may sniff the body as HTML.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A content type taken from data (an upload's stored MIME type, a file extension, a query
parameter) is a hint, not a promise. Without `X-Content-Type-Options: nosniff` a browser may look
at the body and decide for itself, and an "image" or "PDF" that holds markup is then rendered as
HTML on your origin. That is how a stored upload becomes stored XSS.

```ts bad
import type { Response } from 'express';

export function download(res: Response, file: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', file.mime);
  res.end(file.body);
}
```

```ts good
import type { Response } from 'express';

export function download(res: Response, file: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', file.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(file.body);
}
```

## What it flags

A response's content type set from a value that is not fixed in the source, when the same
function never sets `X-Content-Type-Options: nosniff` on that same response and calls none of the
configured `helpers`. A nosniff header set on another object (a second response, a `Map`, a
`Headers`) does not count. Header names may be literals or a `const` in the file that holds one
(`const CT = 'Content-Type'`).
The content type can be set with:

- `setHeader`, `set` or `header` with a `Content-Type` name (any case), or with an object that
  has that key;
- `writeHead(status, { 'Content-Type': ... })`;
- `type(...)` or `contentType(...)`.

A response is a receiver named in `responseObjects` (`res`, `response`, `reply`), or a handler
parameter in the response position whatever its name, recognised the same way
`no-unescaped-html-response` does. Calls that return the response are followed:
`res.status(200).type(mime)` is on `res`, and a `const` alias (`const r = res`) is the same
response. For Koa, add `ctx` to `responseObjects` and `ctx.set(...)` is checked; `ctx.type = value`
assignments are not read.

```ts bad
import express from 'express';

const app = express();
app.get('/files/:id', async (req, out) => {
  const file = await loadFile(req.params.id);
  out.type(file.mime).send(file.body);
});

declare function loadFile(id: string): Promise<{ mime: string; body: Buffer }>;
```

```ts good
import express from 'express';

const app = express();
app.get('/files/:id', async (req, out) => {
  const file = await loadFile(req.params.id);
  out.set('X-Content-Type-Options', 'nosniff');
  out.type(file.mime).send(file.body);
});

declare function loadFile(id: string): Promise<{ mime: string; body: Buffer }>;
```

## What it does not flag

- **Static types**: a string literal, a `const` that holds one, a template or `+` built only from
  those (`` `${ATOM}; charset=utf-8` ``), or a conditional between two of them
  (`csv ? 'text/csv' : 'application/json'`).
- **Other headers**, and header calls on something that is not a response (`headers.set(...)` on
  a `Headers` object).
- **nosniff set on the same response anywhere in the same function**, before or after, in any of
  the forms above and in any case. A runtime value for the header is taken on trust; a literal other than `nosniff` is not.
  A call inside a `with` body does not count when the `with` object may stand in for what it is
  called on: a response or helper name read there and declared outside the body (`r` in
  `const r = res; with (o) { r.set(...) }`, `ctx` in a configured `ctx.res`, a configured helper).

```ts good
import type { Response } from 'express';

export function report(res: Response, csv: boolean, body: string) {
  res.type(csv ? 'text/csv' : 'application/json');
  res.send(body);
}
```

### Blind spot: app-wide middleware

A header set for every response by middleware (`helmet()`, `helmet.noSniff()`, a global
interceptor) is invisible to the rule. A project that does that should leave the rule off, or
name a per-route helper in `helpers`. A nosniff header set in another function, even one that
runs first, does not count either.

### Blind spot: header objects held in a variable

A header object passed by variable, `res.writeHead(200, headers)` or `res.set(headers)`, is not
read, so a dynamic `Content-Type` inside it is not reported, and a nosniff inside it does not
count. Write the object inline, or set the two headers with their own calls.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `responseObjects` | `string[]` | `["res","response","reply"]` | Receivers that are a response. A handler parameter in the response position, or annotated or decorated as one, counts whatever its name. Replaces the defaults. |
| `helpers` | `string[]` | `[]` | Functions that set `X-Content-Type-Options: nosniff` on the response, as callee paths (`applySecurityHeaders`, `headers.noSniff`; a leading `this.` is ignored). A call to one in the same function counts as the header. |

```js
'noctcore-security/require-nosniff-with-dynamic-content-type': ['error', {
  helpers: ['applySecurityHeaders'],
}]
```

```ts bad options={"helpers":["applySecurityHeaders"]}
import type { Response } from 'express';

export function download(res: Response, file: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', file.mime);
  res.end(file.body);
}
```

```ts good options={"helpers":["applySecurityHeaders"]}
import type { Response } from 'express';
import { applySecurityHeaders } from './headers';

export function download(res: Response, file: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', file.mime);
  applySecurityHeaders(res);
  res.end(file.body);
}
```

## When not to use it

Leave it off when nosniff is set for every response by middleware, or when no response ever
takes its content type from data. It is opt-in.

## Related

- [`no-unescaped-html-response`](./no-unescaped-html-response.md) reports HTML built from
  runtime values; this rule covers bodies that were never meant to be HTML at all.
