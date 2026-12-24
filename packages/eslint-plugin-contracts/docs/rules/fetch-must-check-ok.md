# `noctcore-contracts/fetch-must-check-ok`

> A fetch response must be checked with `.ok` or a status comparison before `.json()` parses its body.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`fetch` rejects only on a network failure. A 4xx or 5xx resolves normally, and `.json()` then parses
the error body as if it were data. Wrapping the call in `try` does not help on its own: the code
fails closed, but every bad response surfaces as a parse or schema error that says nothing about the
status the server actually sent. Check the response first, and the failure is named where it happens.

## What it flags

A `.json()` read on a response bound from a configured fetch callee when no check governs it, except an
error body read on a failure path and a body with its own fallback (see
[What it does not flag](#what-it-does-not-flag)).

```ts bad reports=4
// no check at all
export async function loadUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  return res.json();
}

// the check comes after the body is already parsed
export async function loadOrder(id: string) {
  const res = await fetch(`/api/orders/${id}`);
  const data = await res.json();
  if (!res.ok) throw new Error('failed');
  return data;
}

// a single-code guard lets every other error through
export async function findUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  if (res.status === 404) return null;
  return res.json();
}

// `||` runs the parse exactly on the failure path
export async function loadFlags() {
  const res = await fetch('/api/flags');
  return res.ok || res.json();
}
```

```ts good
// guard clause
export async function loadUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  if (!res.ok) {
    throw new Error(`user request failed: ${res.status}`);
  }
  return res.json();
}

// the parse sits in the branch the check permits
export async function findUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  return res.ok ? res.json() : null;
}

// a status split at the success/error boundary, or a switch on success codes
export async function loadOrder(id: string) {
  const res = await fetch(`/api/orders/${id}`);
  if (res.status >= 400) return null;
  return res.json();
}

export async function createOrder() {
  const res = await fetch('/api/orders', { method: 'POST' });
  switch (res.status) { case 200: case 201: return res.json(); default: return null; }
}

// an assertion helper (`assert`, `invariant`, `ensure*`, `expect*`)
export async function loadFlags() {
  const res = await fetch('/api/flags');
  invariant(res.ok, 'user request failed');
  return res.json();
}
```

Three response shapes are tracked: `const res = await fetch(...)` then `res.json()` in the same block,
`fetch(...).then((res) => ...)`, and the unbound `(await fetch(...)).json()`, which is always reported.
Aliases work (`const ok = res.ok; if (!ok) throw ...`). A bare `if (res.status)` or
`typeof res.status === 'number'` is not a check: both are true for a 500.

## What it does not flag

### An error body read on the failure path

A parse is allowed where the check has already shown the response is bad, to report the error: inside
`if (!res.ok)`, in the `else` of `if (res.ok)`, or after an `if (res.ok)` branch that always leaves.
That path has to end in `throw`, in a bare `return`, or in a `.then` callback that always throws. It
must not return or `yield` a value, or `break` or `continue` out of itself, which would take the body
to the code that follows. The check has to be the whole test: with `!res.ok || force` the response may
be good.

A status test shows the response is bad only when no success is on its other side. These do: `ok`,
`===` or `!==` with `200`, and a split at `300` or above (`>= 300`, `>= 400`, `> 299`, `< 300`,
`< 400`, `<= 299`, and so on, up to `400`). A test for another code does not, `201`, `202` and `204`
included: past `if (res.status === 204) return;` the response may still be a 200. Neither does
`>= 200` or `< 200`. Such a test can still count as the check for a parse on its success side.

```ts good
export async function loadUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message ?? res.statusText);
  }
  return res.json();
}
```

```ts bad
export async function loadUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  if (!res.ok) {
    return res.json();
  }
  return null;
}
```

An error body that is not JSON still throws a parse error there and hides the status, unless you add
`.catch` or a `try`. A body that is stored, or passed to a function, before the `throw` or `return` is
not followed, even when that `throw` is caught in the same function.

This allowance holds only for a response that is assigned once, checked through `res.ok` or `res.status`
itself. After a second assignment, to fetch again for example, the check may be about another
response than the one that is parsed, so the parse is reported, also when the new response was checked.
Give the second response a name of its own.

### A body with its own fallback

A parse is also quiet when both of these hold:

- A body that is not JSON does not stop the code. Either the call has its own `.catch(...)` with an
  inline handler that gives back a value, or its statement is all that a `try` holds and the `catch`
  and its `finally` do not `throw`, `return`, `break` or `continue`. An inline handler gives back a value when it
  contains no `throw` and returns only a literal, a name, an object or an array.
- The status of that same variable is asked for on the way to the parse, in the same function:
  - the parse stands in a branch of an `if` that tells every failed response from every good one
    (`ok`, or a status split such as `!== 200` or `>= 400`), or in the branch of an `if` for named
    status codes (`res.status === 412`, `res.status === 416 || res.status === 404`), or
  - such a failure `if` stands before it, in a block that holds the parse, or
  - such a failure `if` is the very next statement after the parse, or after the `try` that holds only
    the parse.

A ternary is not counted here, and neither is a check further down, after other statements or past the
branch the parse stands in, since the code may leave before it gets there.

```ts good
export async function loadUser(id: string) {
  const res = await fetch(`/api/users/${id}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message ?? res.statusText);
  return body;
}
```

This holds only for a response that is assigned once. A status that is never asked for still reports,
and so do a test of one code next to the parse (`if (res.status === 404) return;`), a parse without a
fallback, and a parse that is returned as it stands.

```ts bad reports=2
export async function loadTag() {
  const res = await fetch('/api/latest');
  const body = await res.json().catch(() => null);
  return body?.tag;
}

export async function loadOrder(id: string) {
  const res = await fetch(`/api/orders/${id}`);
  if (!res.ok) return res.json().catch(() => ({}));
  return null;
}
```

A handler that hides a failure in this way is trusted as far as the check, no further: the rule does
not follow what happens to the body, and the check does not have to leave or guard it. So a check that
only logs or counts the failure is accepted, and so is an error body kept in a variable and returned
later. A statement that throws on the fallback value itself is missed as well, although the check after
it is never reached: `Schema.parse(await res.json().catch(() => null))`, or
`const { id } = await res.json().catch(() => null)`.

A fallback that throws again, or leaves the function, keeps the status from being read, so it reports:

```ts bad
export async function loadInvoice() {
  const res = await fetch('/api/invoice');
  const body = await res.json().catch(() => {
    throw new Error('Invalid JSON');
  });
  if (!res.ok) throw new Error(body.message);
  return body;
}
```

### A status matcher

`expect(res.status).toBe(200)` is a comparison, as are `.toEqual` and `.toStrictEqual` with a success
status. `.not.toBe(200)`, `.toBe(404)` and other matchers on `res.status` do not count, and neither
does `expect.soft(res.status).toBe(200)`, which lets the test go on to the parse.

```ts good
export async function loadFlags() {
  const res = await fetch('/api/flags');
  expect(res.status).toBe(200);
  return res.json();
}
```

### Outside its view

Purely syntactic, no type information. A response assigned later (`let res; res = await fetch(...)`),
passed to another function, or returned from a wrapper that is not in `fetchCallees` is not tracked.
A response assigned again after a check that passed, as in `if (!res.ok) throw ...; res = await
fetch(next); return res.json();`, is still treated as checked.
A nested function that reuses the response's name is treated as the same binding. Clients whose
`.json()` already throws on a bad status (ky, for example) do not belong in `fetchCallees`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `fetchCallees` | `(string \| object)[]` | `['fetch']` | Callees that return a `Response`: a bare name, a dotted path, or an object with `name` and `object`. Setting it replaces the default. |
| `fetchFunctions` | `string[]` | (none) | Deprecated alias of `fetchCallees`, kept through 1.x. When both are set, the lists are combined. |

List every name you want tracked, including `fetch` itself:

```js
'noctcore-contracts/fetch-must-check-ok': ['error', {
  fetchCallees: ['fetch', 'globalThis.fetch', 'fetchWithRetry'],
}]
```

The same `fetchCallees` list works for async-safety `require-fetch-timeout`, contracts `fetch-must-check-ok` and security `no-user-controlled-fetch-url`, so declare a wrapper once and pass it to all three. An entry is a string (`'http.fetchWithRetry'`: the last segment is the method, the rest the receiver as written) or an object (`{ object: 'axios', name: 'get', urlArgument: 0, urlProperty: 'url' }`).

## When not to use it

Leave it off if your code never reads a raw `Response`, for example when every request goes through a
client whose `.json()` already throws on a bad status.

## Credits

Based on the `typescript-core/fetch-must-check-ok` rule from
[tsforge](https://github.com/boringstack-xyz/tsforge) (MIT).
