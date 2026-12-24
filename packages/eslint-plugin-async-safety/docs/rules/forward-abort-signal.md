# `noctcore-async-safety/forward-abort-signal`

> A function that accepts an `AbortSignal` but never forwards it to the work it awaits leaves that work uncancellable.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Threading an `AbortSignal` through a call graph is only useful if every layer passes it down. A function that
takes a `signal`, maybe checks `signal.aborted`, but then `await`s a `fetch`/call without passing the signal
along has a dead parameter: callers think they can cancel, but the actual I/O ignores them. The cancel never
reaches the socket.

## What it flags

A function (declaration, expression, or arrow) that:

- accepts a signal: a parameter typed `AbortSignal` or `globalThis.AbortSignal` (also in a union or
  intersection), an untyped parameter named `signal`, the destructured `{ signal }` form, or a
  parameter with an inline object type that has an `AbortSignal` property; **and**
- contains an awaited call or a `fetch(...)` (something that could have received the signal); **and**
- never forwards the signal, and does not check it between awaited steps.

"Forwarding" is deliberately generous: passing the signal as an argument, into an options object, assigning it,
or returning it all count, so the rule errs toward silence rather than false positives. Wiring the abort by
hand counts too: `signal.addEventListener('abort', ...)`, `signal.onabort = ...`, `AbortSignal.any([signal, ...])`.

```ts bad
// signal accepted, fetch left uncancellable
async function load(url: string, signal: AbortSignal) {
  return await fetch(url);
}
```

```ts good
// signal forwarded
async function load(url: string, signal: AbortSignal) {
  return await fetch(url, { signal });
}
```

A check before the first await does not stop anything that is already running, so it still reports:

```ts bad
async function run(id: string, signal: AbortSignal) {
  if (signal.aborted) return;
  await store.update(id);
}
```

```ts good
async function run(id: string, signal: AbortSignal) {
  if (signal.aborted) return;
  await store.update(id, { signal });
}
```

### Object parameters

For a parameter with an inline object type, the signal is the `AbortSignal` property (`query.signal`). Handing
that property, or the whole object, on is forwarding: passing it as an argument, putting it into an object or
array, storing it or returning it. Reading other properties is not, and neither is testing or reading the
signal itself: `if (query.signal)`, `query.signal && ...`, `!query.signal`, `Boolean(query.signal)`,
`query.signal instanceof AbortSignal`, a comparison, a `switch` or `const { aborted } = query.signal`
(also with `!`, `as`, `?? {}` or `|| {}` on the right). Testing the object itself (`if (!query) return`,
`query ? query.url : home`, `typeof query === 'string'`) hands nothing on either.

A copy in a local variable (`const signal = query.signal`) counts as forwarded, whatever happens to the
variable afterwards: the rule does not follow it.

```ts bad
async function load(query: { url: string; signal?: AbortSignal }) {
  return await fetch(query.url);
}
```

```ts good
async function load(query: { url: string; signal?: AbortSignal }) {
  return await fetch(query.url, { signal: query.signal });
}
```

## What it does not flag

- A function that stops on abort itself, by checking `signal.aborted` or calling `signal.throwIfAborted()`
  between awaited steps: after an await, inside a loop that awaits, in a `finally` after one, or in a local
  function that is called at such a place. This does not apply to a function that also calls `fetch` without
  the signal.

```ts good
async function runAll(ids: string[], signal: AbortSignal) {
  for (const id of ids) {
    if (signal.aborted) return;
    await store.update(id);
  }
}
```

```ts good
async function search(signal?: AbortSignal) {
  const catalog = await loadCatalog();
  signal?.throwIfAborted();
  return catalog;
}
```

A `catch` handler that only looks at the signal to sort the error of its own `try` block stops no work, so it
still reports. The check counts when the function awaits again after it (a retry or a fallback in the handler,
or a step after the `try`), when the function awaited something before the `try`, when the handler awaits
something first, or when the whole `try` sits in a loop that awaits. An await in a `finally` block does not
count as that later step: the cleanup runs whatever the check decides.

```ts good
async function read(key: string, signal: AbortSignal) {
  try {
    return await primary.read(key);
  } catch (error) {
    if (signal.aborted) throw error;
    return await replica.read(key);
  }
}
```

```ts bad
async function load(signal: AbortSignal) {
  try {
    show(await store.read());
  } catch (error) {
    if (signal.aborted) return;
    showError(error);
  }
}
```

```ts bad
async function query(sql: string, signal: AbortSignal) {
  const db = open();
  try {
    return await db.query(sql);
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  } finally {
    await db.close();
  }
}
```

```ts good
async function load(signal: AbortSignal) {
  try {
    show(await store.read({ signal }));
  } catch (error) {
    if (signal.aborted) return;
    showError(error);
  }
}
```

- A function with no awaited call or `fetch` (e.g. a pure `while (!signal.aborted)` polling loop): there is
  nothing to forward to.
- A signal forwarded in any form: as a call argument, into an options object (`{ signal }` or
  `{ signal: sig }` under another parameter name), or from inside a nested callback such as a `.map`.
- A function with no signal parameter. A parameter named `signal` with another type (`signal: NodeJS.Signals`
  in a `process.on('SIGTERM', ...)` handler) is not one, and neither is an object or callback whose type only
  mentions `AbortSignal` further inside.

Blind spots, since the rule reads one function and no types:

- It cannot tell whether an awaited call accepts a signal. A function that checks between steps and calls its
  own cancellable helper without the signal is not reported.
- A wrapper around `fetch` is not recognised as `fetch`, and neither is `fetch` kept in a variable or
  bound with `fetch.bind(...)`.
- "After an await" is read in source order, so an await in one branch counts for a check in another. A
  `return await` or `throw await` outside a `try` is the exception: it leaves the function, so a check
  written after that branch does not count it. Only that exact form is: the await in
  `return (await read()).data`, or in a `return` anywhere inside a `try`, still counts.
- A signal on a named type (`options: LoadOptions`), nested deeper in an object, inside a wrapper type
  (`Readonly<{ signal: AbortSignal }>`, `Readonly<AbortSignal>`) or in an array (`AbortSignal[]`) is not
  followed.
- Only TypeScript type annotations are read, not those of another type syntax such as Flow.

## When not to use it

If a function accepts a signal only to poll it and awaits nothing that could take it, but does so in a shape
the rule does not see (a check through a method of another object, say), disable the rule inline there.
