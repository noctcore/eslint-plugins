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
error body read on a failure path (see [What it does not flag](#what-it-does-not-flag)).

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

This allowance does not hold for a response that may be assigned again between the check and the
parse, to fetch again for example: the check says nothing about the new one, so the parse is
reported. That covers an assignment written between the two, one in a loop that holds the parse but
not the check, and one in a nested function that does not hold the parse, wherever it is written and
whether or not it runs there. It also covers a parse in a function nested inside the one that declares
the response, such as a timer callback or a helper: when the response is assigned anywhere after that
function starts, only a check inside the function counts, because the function can run later or again.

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
