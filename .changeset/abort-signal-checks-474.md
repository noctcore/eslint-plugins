---
'@noctcore/eslint-plugin-async-safety': patch
---

`forward-abort-signal` accepts a signal that is checked between awaited steps, and reads the signal of an object parameter.

Behaviour change: a function that checks `signal.aborted` or calls `signal.throwIfAborted()` after an await, inside a loop that awaits, in a `finally` after one, or in a local function called at such a place is no longer reported, unless it calls `fetch`. A check in a `catch` handler counts the awaits of its own `try` block only when the function awaits again after the check, not counting a `finally` block. A parameter is a signal only when its type is `AbortSignal` (alone, in a union or an intersection), so an object or callback type that merely mentions `AbortSignal` no longer counts. For an inline object type with an `AbortSignal` property, the rule now follows that property: `query.signal` handed on (passed, stored or returned) is forwarding, while testing or reading it is not. Signals inside an array or a wrapper type such as `Readonly<{ ... }>`, and annotations of another type syntax (Flow), are no longer read. Some code is newly reported, where a test used to count as forwarding: a function that only tests its object parameter (`if (!options) return`, `options ? options.id : 1`) without handing its signal on, and one that only checks `signal!.aborted` before its first await.

No option brings the old reports back.

Docs: /rules/async-safety/forward-abort-signal/
