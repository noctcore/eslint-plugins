---
'@noctcore/eslint-plugin-async-safety': patch
---

`forward-abort-signal` accepts a signal that is checked between awaited steps, and reads the signal of an object parameter.

Behaviour change: a function that checks `signal.aborted` or calls `signal.throwIfAborted()` after an await, inside a loop that awaits, or in a local function called at such a place is no longer reported, unless it calls `fetch`. A parameter is a signal only when its type is `AbortSignal` (alone, in a union or an intersection), so an object or callback type that merely mentions `AbortSignal` no longer counts. For an inline object type with an `AbortSignal` property, the rule now follows that property: `query.signal` passed on is forwarding.

No option brings the old reports back.

Docs: /rules/async-safety/forward-abort-signal/
