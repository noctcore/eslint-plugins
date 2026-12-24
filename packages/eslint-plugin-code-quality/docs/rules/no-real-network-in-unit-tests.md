# `noctcore-code-quality/no-real-network-in-unit-tests`

> Unit tests must not perform real network I/O.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

It is in `strict`, not in `recommended`: a server whose `listen` call is in another file, such as one
started through a class or a helper, is not recognised, so a request to it is reported.

A unit test that calls `fetch` or `axios` for real depends on a server, a port, DNS and the network
being up. It is slow, flaky and order-dependent, and it hides the fact that the code under test has
no seam for a test double. Mock the client, or move the test to an integration suite where real I/O
is the point.

## What it flags

In a unit test file (a path ending in one of `testFileSuffixes`, and not containing any
`integrationMarkers`):

- a call to a `networkCallees` global: `fetch(...)`, `globalThis.fetch(...)`, `window.fetch(...)`;
- a call to an `httpClients` client or its request methods: `axios(...)`, `axios.get(...)`,
  `axios.post(...)`, and `put` / `patch` / `delete` / `head` / `options` / `request`.

```ts bad filename=src/api/client.test.ts
it('loads the profile', async () => {
  const res = await fetch('https://api.example.com/me');
  expect(res.status).toBe(200);
});
```

```ts good filename=src/api/client.test.ts
it('loads the profile', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"id":1}')));
  expect(await loadProfile()).toEqual({ id: 1 });
});
```

A test that needs the real server moves to an integration suite:

```ts good filename=src/api/client.integration.test.ts relocation
it('loads the profile', async () => {
  const res = await fetch('https://api.example.com/me');
  expect(res.status).toBe(200);
});
```

## What it does not flag

- a locally declared double (`const fetch = vi.fn()`); an imported `fetch` is still reported;
- a global the file stubs (`vi.stubGlobal('fetch', ...)`, `jest.spyOn(globalThis, 'fetch')`,
  `globalThis.fetch = vi.fn()`);
- a client whose module the file mocks (`vi.mock('axios')`, `jest.mock('node-fetch')`);
- `fetch` and every HTTP client in a file that imports from a `mockServerModules` entry or a subpath
  of one (`msw`, `msw/node`, `msw/browser`): the mock server answers or blocks the request. A type-only
  import does not count, also when written `import { type HttpHandler } from 'msw'`;
- a request in a file that starts a server of its own: a `.listen()` call with a port written in it
  (`app.listen(0)`, `server.listen({ port })`), or `createServer` imported under its own name from
  `node:http`, `node:https` or `node:http2`. A URL written with another host is still reported, also
  at the start of a `+` concatenation, inside `new URL(...)` (as the URL or its base) or
  `new Request(...)`, behind `.href` and behind `as`; `localhost`, `127.x.x.x`, `0.0.0.0` and `[::1]`
  are not;
- a method that only shares a name (`repository.fetch(1)`, `store.get('k')`);
- files that are not unit tests, or whose path contains an `integrationMarkers` entry.

```ts good filename=src/api/client.test.ts
import { http, HttpResponse } from 'msw';
import { server } from './server';

it('reads the mocked profile', async () => {
  server.use(http.get('http://localhost:3000/me', () => HttpResponse.json({ id: 1 })));
  await fetch('http://localhost:3000/me');
});
```

### Limitations

The rule sees calls in the test file only, not network calls made by the code under test.

An MSW import is taken as proof for the whole file. MSW can still let a request it has no handler for
through to the network, depending on its `onUnhandledRequest` setting, which the rule does not read;
set it to `'error'`.

A server in the file is taken as the target of every request whose host the rule cannot read, such as
`fetch(url)` or `axios({ url })`, even when that request goes elsewhere. A host written inside a
config object is not read, and neither is one behind another call, such as
`new URL(...).toString()`.

Not every server is recognised. A `listen` call in another file (behind `await server.start()` or a
helper) is not seen, `server.listen()` and `server.listen(port)` write no port, and neither does
`createServer` reached through `require` or a renamed import count.

A mock server that only a setup file starts is not seen: `fetch` in a test file that does not import
from `msw` is still reported. Add that file's suffix to `integrationMarkers` or disable the rule
for it.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `testFileSuffixes` | `string[]` | `.test` / `.spec` with `.ts`, `.tsx`, `.js`, `.jsx` | A file is a unit test when its path ends with one of these. |
| `integrationMarkers` | `string[]` | `.integration.test.`, `.integration.spec.`, `.e2e.test.`, `.e2e.spec.`, `.e2e-spec.`, `/integration/`, `/e2e/` | A test file whose path, relative to the ESLint working directory, contains one of these is skipped. |
| `networkCallees` | `string[]` | `["fetch"]` | Global functions that perform network I/O. |
| `httpClients` | `string[]` | `["axios"]` | HTTP clients whose direct call or request methods perform network I/O. |
| `mockServerModules` | `string[]` | `["msw"]` | A file that imports one of these, or a subpath of one, is skipped. `[]` turns that off. |

```js
'noctcore-code-quality/no-real-network-in-unit-tests': ['error', {
  integrationMarkers: ['.integration.', '/e2e/', '.live.'],
  httpClients: ['axios', 'ky'],
}]
```

## When not to use it

If your unit tests deliberately run against a local server that another file starts, name those files
with an integration marker instead of turning the rule off.

## Credits

Based on a rule from [tsforge](https://github.com/boringstack-xyz/tsforge) (MIT). See
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
